const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
const typescript = require("typescript");

function loadLocalEnv() {
  const envPath = path.resolve(process.cwd(), ".env.local");
  if (!fs.existsSync(envPath)) return;
  for (const line of fs.readFileSync(envPath, "utf8").split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (!match || match[1] in process.env) continue;
    process.env[match[1]] = match[2].replace(/^(["'])(.*)\1$/, "$2");
  }
}

function loadDemoPrompts() {
  const sourcePath = path.resolve(process.cwd(), "src/lib/demo-content.ts");
  const source = fs.readFileSync(sourcePath, "utf8");
  const javascript = typescript.transpile(source, { module: typescript.ModuleKind.CommonJS });
  const compiledModule = new Module(sourcePath, module);
  compiledModule.filename = sourcePath;
  compiledModule.paths = Module._nodeModulePaths(path.dirname(sourcePath));
  compiledModule._compile(javascript, sourcePath);
  return compiledModule.exports.demoPrompts;
}

function normalize(value) {
  return value
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .trim()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ");
}

async function main() {
  loadLocalEnv();
  const supabaseUrl = process.env.SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !serviceRoleKey) {
    throw new Error("Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in .env.local first.");
  }

  async function rest(pathname, options = {}) {
    const response = await fetch(`${supabaseUrl.replace(/\/$/, "")}/rest/v1/${pathname}`, {
      ...options,
      headers: {
        apikey: serviceRoleKey,
        Authorization: `Bearer ${serviceRoleKey}`,
        "Content-Type": "application/json",
        ...options.headers,
      },
    });
    if (!response.ok) {
      throw new Error(`Supabase returned ${response.status}: ${await response.text()}`);
    }
    return response.status === 204 ? null : response.json();
  }

  const seedWeightByTier = {
    "Happy Path": 50,
    Boilerplate: 20,
    "Corner Case": 8,
    Heisenbug: 3,
    "Undefined Behavior": 1,
  };
  const prompts = loadDemoPrompts();

  for (const prompt of prompts) {
    if (prompt.answers.length < 15) {
      throw new Error(`Prompt "${prompt.id}" needs at least 15 reviewed answers before it can go live.`);
    }
    await rest("prompts?on_conflict=id", {
      method: "POST",
      headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
      body: JSON.stringify({
        id: prompt.id,
        text: prompt.text,
        category: prompt.category,
        status: "live",
        scope_notes: prompt.scopeNotes ?? "",
        exclusions: prompt.exclusions ?? [],
        source_strategy: prompt.sourceStrategy ?? "",
      }),
    });

    const insertedAnswers = await rest("answers?on_conflict=prompt_id,canonical", {
      method: "POST",
      headers: { Prefer: "resolution=merge-duplicates,return=representation" },
      body: JSON.stringify(prompt.answers.map((answer) => ({
        prompt_id: prompt.id,
        canonical: answer.canonical,
        note: answer.note,
        tier: answer.tier,
        familiarity_score: answer.familiarityScore ?? null,
        editorial_notes: answer.editorialNotes ?? "",
        seed_weight: seedWeightByTier[answer.tier],
      }))),
    });
    const answerIdByCanonical = new Map(insertedAnswers.map((answer) => [answer.canonical, answer.id]));
    const aliasOwner = new Map();

    for (const answer of prompt.answers) {
      const answerId = answerIdByCanonical.get(answer.canonical);
      if (!answerId) throw new Error(`Could not resolve imported answer: ${answer.canonical}`);
      for (const alias of [answer.canonical, ...answer.aliases]) {
        const aliasNorm = normalize(alias);
        const existingOwner = aliasOwner.get(aliasNorm);
        if (existingOwner && existingOwner !== answerId) {
          throw new Error(`Alias "${alias}" maps to multiple answers for prompt "${prompt.id}".`);
        }
        aliasOwner.set(aliasNorm, answerId);
      }
    }
    const aliases = [...aliasOwner.entries()].map(([alias_norm, answer_id]) => ({
      prompt_id: prompt.id,
      answer_id,
      alias_norm,
    }));

    await rest("answer_aliases?on_conflict=prompt_id,alias_norm", {
      method: "POST",
      headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
      body: JSON.stringify(aliases),
    });

    const sources = prompt.answers.flatMap((answer) => {
      const answerId = answerIdByCanonical.get(answer.canonical);
      return (answer.sources ?? []).map((source) => ({
        prompt_id: prompt.id,
        answer_id: answerId,
        source_kind: source.kind,
        source_ref: source.ref,
        source_title: source.title,
        evidence_note: source.evidenceNote ?? "",
      }));
    });
    if (sources.length > 0) {
      await rest("answer_sources?on_conflict=answer_id,source_kind,source_ref", {
        method: "POST",
        headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
        body: JSON.stringify(sources),
      });
    }
    process.stdout.write(`Imported ${prompt.id}: ${prompt.answers.length} answers\n`);
  }

  process.stdout.write("Demo content is live. Seed weights are provisional placeholders.\n");
}

main().catch((error) => {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
});
