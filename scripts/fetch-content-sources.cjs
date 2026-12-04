const { loadLocalEnv, readJson, writeJson } = require("./content-pipeline.cjs");

async function main() {
  loadLocalEnv();
  const briefPath = process.argv[2];
  if (!briefPath) throw new Error("Usage: npm run content:fetch-sources -- content/briefs/<brief>.json");
  const brief = readJson(briefPath);
  const queries = brief.sourceQueries ?? [];
  if (!queries.length) throw new Error("Add one or more sourceQueries to the brief.");

  const sources = [];
  for (const source of queries) {
    if (source.kind === "editorial_records") {
      if (!source.id || !source.title || !Array.isArray(source.records) || source.records.length === 0) {
        throw new Error("Each editorial_records source needs id, title, and a non-empty records array.");
      }
      if (source.records.some((record) => !record.recordRef || !record.label)) {
        throw new Error(`Every ${source.id} record needs recordRef and label.`);
      }
      sources.push({
        id: source.id, kind: source.kind, title: source.title, url: source.url ?? "",
        retrievedAt: new Date().toISOString(), records: source.records,
      });
      process.stdout.write(`${source.id}: ${source.records.length} editorial records\n`);
      continue;
    }
    if (source.kind !== "wikidata_sparql") throw new Error(`Unsupported source kind: ${source.kind}`);
    if (!source.id || !source.title || !source.query) throw new Error("Each source query needs id, title, and query.");
    const response = await fetch("https://query.wikidata.org/sparql?query=" + encodeURIComponent(source.query), {
      headers: {
        Accept: "application/sparql-results+json",
        "User-Agent": "EdgeCaseContentPipeline/0.1 (editorial research)",
      },
    });
    if (!response.ok) throw new Error(`Wikidata query ${source.id} failed (${response.status}): ${await response.text()}`);
    const result = await response.json();
    sources.push({
      id: source.id,
      kind: source.kind,
      title: source.title,
      url: `https://query.wikidata.org/#${encodeURIComponent(source.query)}`,
      query: source.query,
      retrievedAt: new Date().toISOString(),
      records: (result.results?.bindings ?? []).map((binding) => Object.fromEntries(
        Object.entries(binding).map(([key, cell]) => [key, cell.value]),
      )),
    });
    process.stdout.write(`${source.id}: ${sources.at(-1).records.length} source records\n`);
  }
  const outPath = process.argv[3] ?? `content/source-bundles/${brief.id}.json`;
  writeJson(outPath, { schemaVersion: 1, briefId: brief.id, fetchedAt: new Date().toISOString(), sources });
  process.stdout.write(`Saved source bundle to ${outPath}\n`);
}

main().catch((error) => { process.stderr.write(`${error.message}\n`); process.exitCode = 1; });
