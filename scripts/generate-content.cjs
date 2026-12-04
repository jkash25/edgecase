const { loadLocalEnv, readJson, writeJson } = require("./content-pipeline.cjs");

const tierNames = ["Happy Path", "Boilerplate", "Corner Case", "Heisenbug", "Undefined Behavior"];
const schema = {
  type: "object", additionalProperties: false, required: ["candidates"], properties: {
    candidates: { type: "array", items: {
      type: "object", additionalProperties: false,
      required: ["id", "text", "category", "scopeNotes", "exclusions", "editorialRationale", "answers"],
      properties: {
        id: { type: "string" }, text: { type: "string" }, category: { type: "string" },
        scopeNotes: { type: "string" }, exclusions: { type: "array", items: { type: "string" } },
        editorialRationale: { type: "string" },
        answers: { type: "array", items: {
          type: "object", additionalProperties: false,
          required: ["canonical", "aliases", "note", "sources", "familiarityScore", "familiarityRationale", "suggestedTier", "editorialNotes"],
          properties: {
            canonical: { type: "string" }, aliases: { type: "array", items: { type: "string" } },
            note: { type: "string" }, sources: { type: "array", items: {
              type: "object", additionalProperties: false, required: ["sourceId", "recordRef", "evidenceNote"],
              properties: { sourceId: { type: "string" }, recordRef: { type: "string" }, evidenceNote: { type: "string" } },
            } },
            familiarityScore: { type: "integer", minimum: 0, maximum: 100 },
            familiarityRationale: { type: "string" }, suggestedTier: { type: "string", enum: tierNames },
            editorialNotes: { type: "string" },
          },
        } },
      },
    } },
  },
};

async function main() {
  loadLocalEnv();
  const briefPath = process.argv[2];
  if (!briefPath) throw new Error("Usage: npm run content:generate -- <brief.json> <source-bundle.json> [output.json]");
  const sourcePath = process.argv[3];
  if (!sourcePath) throw new Error("Provide the source bundle created by content:fetch-sources.");
  const brief = readJson(briefPath);
  const bundle = readJson(sourcePath);
  if (bundle.briefId !== brief.id) throw new Error("Source bundle belongs to a different brief.");
  if (!process.env.OPENAI_API_KEY || !process.env.OPENAI_MODEL) throw new Error("Set OPENAI_API_KEY and OPENAI_MODEL in .env.local.");
  const sourceIds = new Set(bundle.sources.map((source) => source.id));
  if (!bundle.sources.length || bundle.sources.some((source) => !source.records?.length)) throw new Error("Source bundle must contain non-empty source records.");

  const response = await fetch("https://api.openai.com/v1/responses", {
    method: "POST",
    headers: { Authorization: `Bearer ${process.env.OPENAI_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: process.env.OPENAI_MODEL,
      instructions: [
        "You are an editorial researcher for Edge Case, a daily computer-science answer rarity game.",
        "Create up to three open-ended prompts with clear qualifiers and candidate answer banks drawn only from the supplied source records.",
        "Do not invent answers or sources. Every answer must cite at least one source ID and the exact recordRef value from its record (usually an entity URI), plus state what the record supports.",
        "Avoid duplicates and aliases that collide. Aliases should be genuine spelling, abbreviation, or naming variants.",
        "Suggest the five fixed tiers by likely human answer frequency: Happy Path is common, Boilerplate familiar, Corner Case less common, Heisenbug niche, Undefined Behavior exceptionally obscure.",
        "Familiarity scores are an editorial estimate (0 common to 100 obscure), not measured corpus statistics. Explain uncertainty in editorialNotes.",
        "Each answer needs a concise educational note. Exclude unsupported facts and ambiguous answers.",
      ].join(" "),
      input: JSON.stringify({ brief, sourceBundle: bundle }),
      text: { format: { type: "json_schema", name: "edgecase_content_candidates", strict: true, schema } },
    }),
  });
  if (!response.ok) throw new Error(`OpenAI Responses API returned ${response.status}: ${await response.text()}`);
  const result = await response.json();
  const outputText = result.output?.flatMap((item) => item.content ?? []).find((part) => part.type === "output_text")?.text;
  if (!outputText) throw new Error("OpenAI response did not contain structured output text.");
  const generated = JSON.parse(outputText);
  const candidates = generated.candidates.map((candidate) => ({
    ...candidate,
    approved: false,
    status: "pending_review",
    answers: candidate.answers.map((answer) => ({
      ...answer,
      sources: answer.sources.map((citation) => {
        if (!sourceIds.has(citation.sourceId)) throw new Error(`Model cited unknown source ${citation.sourceId}.`);
        const source = bundle.sources.find((entry) => entry.id === citation.sourceId);
          const recordExists = source.records.some((record) => Object.values(record).includes(citation.recordRef));
          if (!recordExists) throw new Error(`Model cited a recordRef not present in ${citation.sourceId}: ${citation.recordRef}`);
          return { kind: source.kind, ref: citation.recordRef, title: source.title, evidenceNote: citation.evidenceNote };
      }),
    })),
  }));
  const outputPath = process.argv[4] ?? `content/review/${brief.id}-${new Date().toISOString().slice(0, 10)}.json`;
  writeJson(outputPath, { schemaVersion: 1, generatedAt: new Date().toISOString(), model: process.env.OPENAI_MODEL, briefId: brief.id, candidates });
  process.stdout.write(`Generated ${candidates.length} prompt candidates for review at ${outputPath}\n`);
  process.stdout.write("No candidate is published automatically. Review, edit, mark exactly one approved, then run content:import-approved.\n");
}

main().catch((error) => { process.stderr.write(`${error.message}\n`); process.exitCode = 1; });
