const fs = require("node:fs");
const path = require("node:path");

function loadLocalEnv() {
  const envPath = path.resolve(process.cwd(), ".env.local");
  if (!fs.existsSync(envPath)) return;
  for (const line of fs.readFileSync(envPath, "utf8").split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (!match || match[1] in process.env) continue;
    process.env[match[1]] = match[2].replace(/^(["'])(.*)\1$/, "$2");
  }
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(path.resolve(file), "utf8"));
}

function writeJson(file, value) {
  const destination = path.resolve(file);
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.writeFileSync(destination, `${JSON.stringify(value, null, 2)}\n`);
}

function normalize(value) {
  return value.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().trim()
    .replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\s+/g, " ");
}

function validateBatch(batch) {
  const errors = [];
  if (batch?.schemaVersion !== 1) errors.push("schemaVersion must be 1");
  if (!Array.isArray(batch?.candidates) || batch.candidates.length === 0) {
    errors.push("candidates must be a non-empty array");
    return errors;
  }
  const ids = new Set();
  const tiers = new Set(["Happy Path", "Boilerplate", "Corner Case", "Heisenbug", "Undefined Behavior"]);
  for (const [index, candidate] of batch.candidates.entries()) {
    const prefix = `candidates[${index}]`;
    if (!candidate.id || ids.has(candidate.id)) errors.push(`${prefix}.id must be present and unique`);
    ids.add(candidate.id);
    for (const key of ["text", "category"]) if (!candidate[key]?.trim()) errors.push(`${prefix}.${key} is required`);
    if (candidate.approved !== true && candidate.approved !== false) errors.push(`${prefix}.approved must be a boolean`);
    if (!Array.isArray(candidate.answers) || candidate.answers.length < 15) errors.push(`${prefix}.answers needs at least 15 candidates before approval`);
    const canonicals = new Set();
    const aliases = new Map();
    for (const [answerIndex, answer] of (candidate.answers ?? []).entries()) {
      const answerPrefix = `${prefix}.answers[${answerIndex}]`;
      if (!answer.canonical?.trim()) errors.push(`${answerPrefix}.canonical is required`);
      if (!tiers.has(answer.suggestedTier)) errors.push(`${answerPrefix}.suggestedTier is invalid`);
      if (!Array.isArray(answer.aliases)) errors.push(`${answerPrefix}.aliases must be an array`);
      if (!Array.isArray(answer.sources) || answer.sources.length === 0) errors.push(`${answerPrefix}.sources must cite at least one source`);
      const canonical = normalize(answer.canonical ?? "");
      if (canonicals.has(canonical)) errors.push(`${answerPrefix}.canonical duplicates another answer`);
      canonicals.add(canonical);
      for (const alias of [answer.canonical, ...(answer.aliases ?? [])]) {
        const normalized = normalize(alias);
        if (aliases.has(normalized) && aliases.get(normalized) !== canonical) errors.push(`${answerPrefix} alias "${alias}" collides with another answer`);
        aliases.set(normalized, canonical);
      }
      if (answer.familiarityScore != null && (!Number.isFinite(answer.familiarityScore) || answer.familiarityScore < 0 || answer.familiarityScore > 100)) {
        errors.push(`${answerPrefix}.familiarityScore must be between 0 and 100`);
      }
    }
  }
  return errors;
}

module.exports = { loadLocalEnv, readJson, writeJson, normalize, validateBatch };
