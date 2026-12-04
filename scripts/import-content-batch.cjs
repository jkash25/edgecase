const { loadLocalEnv, readJson, normalize, validateBatch } = require("./content-pipeline.cjs");

async function main() {
  loadLocalEnv();
  const file = process.argv[2];
  if (!file) throw new Error("Usage: npm run content:import-approved -- <review-batch.json>");
  const batch = readJson(file);
  const errors = validateBatch(batch);
  if (errors.length) throw new Error(`Batch validation failed:\n${errors.map((error) => `- ${error}`).join("\n")}`);
  const approved = batch.candidates.filter((candidate) => candidate.approved === true);
  if (approved.length !== 1) throw new Error("Mark exactly one candidate with approved: true before importing.");
  const prompt = approved[0];
  if (prompt.answers.length < 15) throw new Error("At least 15 reviewed answers are required before a prompt can go live.");
  const supabaseUrl = process.env.SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !serviceRoleKey) throw new Error("Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in .env.local first.");

  async function rest(pathname, options = {}) {
    const response = await fetch(`${supabaseUrl.replace(/\/$/, "")}/rest/v1/${pathname}`, {
      ...options,
      headers: { apikey: serviceRoleKey, Authorization: `Bearer ${serviceRoleKey}`, "Content-Type": "application/json", ...options.headers },
    });
    if (!response.ok) throw new Error(`Supabase returned ${response.status}: ${await response.text()}`);
    return response.status === 204 ? null : response.json();
  }

  const seedWeightByTier = { "Happy Path": 50, Boilerplate: 20, "Corner Case": 8, Heisenbug: 3, "Undefined Behavior": 1 };
  await rest("prompts?on_conflict=id", {
    method: "POST", headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
    body: JSON.stringify({ id: prompt.id, text: prompt.text, category: prompt.category, status: "live", scope_notes: prompt.scopeNotes, exclusions: prompt.exclusions, source_strategy: `Editorially approved batch ${batch.briefId}; ${prompt.editorialRationale}` }),
  });

  const rows = await rest("answers?on_conflict=prompt_id,canonical", {
    method: "POST", headers: { Prefer: "resolution=merge-duplicates,return=representation" },
    body: JSON.stringify(prompt.answers.map((answer) => ({
      prompt_id: prompt.id, canonical: answer.canonical, note: answer.note, tier: answer.suggestedTier,
      familiarity_score: answer.familiarityScore,
      editorial_notes: [answer.familiarityRationale, answer.editorialNotes].filter(Boolean).join(" "),
      seed_weight: seedWeightByTier[answer.suggestedTier],
    }))),
  });
  const idByCanonical = new Map(rows.map((row) => [row.canonical, row.id]));
  const aliasOwner = new Map();
  for (const answer of prompt.answers) {
    const answerId = idByCanonical.get(answer.canonical);
    if (!answerId) throw new Error(`Could not resolve imported answer ${answer.canonical}`);
    for (const alias of [answer.canonical, ...answer.aliases]) {
      const aliasNorm = normalize(alias);
      if (aliasOwner.has(aliasNorm) && aliasOwner.get(aliasNorm) !== answerId) throw new Error(`Alias collision: ${alias}`);
      aliasOwner.set(aliasNorm, answerId);
    }
  }
  await rest("answer_aliases?on_conflict=prompt_id,alias_norm", {
    method: "POST", headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
    body: JSON.stringify([...aliasOwner].map(([alias_norm, answer_id]) => ({ prompt_id: prompt.id, answer_id, alias_norm }))),
  });
  const sources = prompt.answers.flatMap((answer) => (answer.sources ?? []).map((source) => ({
    prompt_id: prompt.id, answer_id: idByCanonical.get(answer.canonical), source_kind: source.kind,
    source_ref: source.ref, source_title: source.title, evidence_note: source.evidenceNote,
  })));
  if (sources.length) await rest("answer_sources?on_conflict=answer_id,source_kind,source_ref", {
    method: "POST", headers: { Prefer: "resolution=merge-duplicates,return=minimal" }, body: JSON.stringify(sources),
  });
  process.stdout.write(`Imported approved prompt ${prompt.id} with ${prompt.answers.length} answers.\n`);
}

main().catch((error) => { process.stderr.write(`${error.message}\n`); process.exitCode = 1; });
