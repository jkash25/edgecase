import { NextResponse } from "next/server";
import { randomUUID } from "node:crypto";
import { adminSupabase, isAdminRequest } from "@/lib/admin-server";

const tiers = ["Happy Path", "Boilerplate", "Corner Case", "Heisenbug", "Undefined Behavior"];
const outputSchema = {
  type: "object", additionalProperties: false, required: ["candidates"], properties: {
    candidates: { type: "array", items: {
      type: "object", additionalProperties: false,
      required: ["id", "text", "category", "scopeNotes", "exclusions", "editorialRationale", "answers"],
      properties: {
        id: { type: "string" }, text: { type: "string" }, category: { type: "string" },
        scopeNotes: { type: "string" }, exclusions: { type: "array", items: { type: "string" } },
        editorialRationale: { type: "string" }, answers: { type: "array", items: {
          type: "object", additionalProperties: false,
          required: ["canonical", "aliases", "note", "sources", "familiarityScore", "familiarityRationale", "suggestedTier", "editorialNotes"],
          properties: {
            canonical: { type: "string" }, aliases: { type: "array", items: { type: "string" } },
            note: { type: "string" }, sources: { type: "array", items: {
              type: "object", additionalProperties: false, required: ["sourceId", "recordRef", "evidenceNote"],
              properties: { sourceId: { type: "string" }, recordRef: { type: "string" }, evidenceNote: { type: "string" },
            } } },
            familiarityScore: { type: "integer", minimum: 0, maximum: 100 }, familiarityRationale: { type: "string" },
            suggestedTier: { type: "string", enum: tiers }, editorialNotes: { type: "string" },
          },
        } },
      },
    } },
  },
};

type SourceSpec = { id: string; kind: string; title: string; query?: string; url?: string; records?: Record<string, unknown>[] };
type SourceSnapshot = SourceSpec & { retrievedAt: string; records: Record<string, string>[] };

async function fetchSources(specs: SourceSpec[]): Promise<SourceSnapshot[]> {
  if (!Array.isArray(specs) || specs.length === 0) throw new Error("Add at least one source query or editor-supplied source record.");
  const sources: SourceSnapshot[] = [];
  for (const source of specs) {
    if (!source.id || !source.title) throw new Error("Each source needs an ID and title.");
    if (source.kind === "editorial_records") {
      if (!Array.isArray(source.records) || source.records.length === 0 || source.records.some((record) => !record.recordRef || !record.label)) {
        throw new Error(`Source ${source.id} needs records with recordRef and label fields.`);
      }
      sources.push({ ...source, retrievedAt: new Date().toISOString(), records: source.records as Record<string, string>[] });
      continue;
    }
    if (source.kind !== "wikidata_sparql" || !source.query) throw new Error(`Unsupported or incomplete source: ${source.id}`);
    const response = await fetch(`https://query.wikidata.org/sparql?query=${encodeURIComponent(source.query)}`, {
      headers: { Accept: "application/sparql-results+json", "User-Agent": "EdgeCaseEditorialDashboard/0.1" },
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) throw new Error(`Wikidata source ${source.id} failed (${response.status}).`);
    const result = await response.json() as { results?: { bindings?: Record<string, { value: string }>[] } };
    const records = (result.results?.bindings ?? []).map((binding) => Object.fromEntries(
      Object.entries(binding).map(([key, value]) => [key, value.value]),
    ));
    if (!records.length) throw new Error(`Source ${source.id} returned no records.`);
    sources.push({ ...source, retrievedAt: new Date().toISOString(), records });
  }
  return sources;
}

export async function POST(request: Request) {
  if (!isAdminRequest(request)) return NextResponse.json({ error: "Sign in as admin first." }, { status: 401 });
  if (!process.env.OPENAI_API_KEY || !process.env.OPENAI_MODEL) return NextResponse.json({ error: "Set OPENAI_API_KEY and OPENAI_MODEL on the production server." }, { status: 503 });
  let brief: { id?: string; goal?: string; topic?: string; audience?: string; promptRequirements?: string[]; exclusions?: string[]; editorialNotes?: string; sourceQueries?: SourceSpec[] };
  try { brief = await request.json(); } catch { return NextResponse.json({ error: "Send a valid prompt brief." }, { status: 400 }); }
  if (!brief || typeof brief !== "object" || !brief.id || !brief.topic || !Array.isArray(brief.sourceQueries)) return NextResponse.json({ error: "Brief ID, topic, and sourceQueries are required." }, { status: 400 });
  try {
    const sources = await fetchSources(brief.sourceQueries);
    const response = await fetch("https://api.openai.com/v1/responses", {
      method: "POST", headers: { Authorization: `Bearer ${process.env.OPENAI_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: process.env.OPENAI_MODEL,
        instructions: [
          "You are an editorial researcher for Edge Case, a daily computer-science answer rarity game.",
          "Draft up to 3 open-ended prompts with precise qualifiers and at least 15 candidate answers each, drawn only from the supplied reference records.",
          "Use stable lowercase kebab-case IDs. Do not invent answers, evidence, or citations. Each answer needs the exact source ID and recordRef value that supports it.",
          "Aliases must be genuine variants, never conflicting answers. Give concise educational notes.",
          "Suggest tiers by likely human recall frequency: Happy Path is very common, Boilerplate familiar, Corner Case less common, Heisenbug niche, Undefined Behavior exceptionally obscure.",
          "Familiarity score is an editorial estimate from 0 (obscure) to 100 (familiar), not a measured corpus value. State uncertainty in editorial notes.",
        ].join(" "),
        input: JSON.stringify({ brief, sourceBundle: sources }),
        text: { format: { type: "json_schema", name: "edgecase_review_candidates", strict: true, schema: outputSchema } },
      }),
      signal: AbortSignal.timeout(90_000),
    });
    if (!response.ok) throw new Error(`OpenAI returned ${response.status}: ${await response.text()}`);
    const output = await response.json() as { output?: { content?: { type: string; text?: string }[] }[] };
    const outputText = output.output?.flatMap((item) => item.content ?? []).find((part) => part.type === "output_text")?.text;
    if (!outputText) throw new Error("Model response did not contain structured output.");
    const parsed = JSON.parse(outputText) as { candidates: Record<string, unknown>[] };
    if (!Array.isArray(parsed.candidates) || !parsed.candidates.length) throw new Error("Model returned no prompt candidates.");
    const sourceById = new Map(sources.map((source) => [source.id, source]));
    const candidates = parsed.candidates.map((candidate, index) => {
      if (typeof candidate.id !== "string" || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(candidate.id)) throw new Error("Generated prompt ID was not a lowercase slug. Regenerate the batch.");
      const answers = candidate.answers as { sources: { sourceId: string; recordRef: string; evidenceNote: string }[] }[];
      for (const answer of answers) {
        if (!Array.isArray(answer.sources) || !answer.sources.length) throw new Error("An answer is missing source evidence.");
        answer.sources = answer.sources.map((citation) => {
          const source = sourceById.get(citation.sourceId);
          if (!source || !source.records.some((record) => Object.values(record).includes(citation.recordRef))) throw new Error(`Invalid citation ${citation.recordRef} in ${citation.sourceId}.`);
          return { kind: source.kind, ref: citation.recordRef, title: source.title, evidenceNote: citation.evidenceNote, retrievedAt: source.retrievedAt } as never;
        });
      }
      return { ...candidate, id: `${candidate.id}-${randomUUID().slice(0, 8)}-${index + 1}`, approved: false, status: "pending_review" };
    });
    const content = { schemaVersion: 1, briefId: brief.id, model: process.env.OPENAI_MODEL, generatedAt: new Date().toISOString(), sourceBundle: sources, candidates };
    const rows = await adminSupabase<{ id: string }[]>("content_batches?select=id", {
      method: "POST", headers: { Prefer: "return=representation" },
      body: JSON.stringify({ brief_id: brief.id, model: process.env.OPENAI_MODEL, content, status: "review" }),
    });
    return NextResponse.json({ id: rows[0].id, candidateCount: candidates.length }, { status: 201 });
  } catch (error) {
    console.error("Unable to generate review candidates", error);
    return NextResponse.json({ error: error instanceof Error ? error.message : "Candidate generation failed." }, { status: 503 });
  }
}
