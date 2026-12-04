const { readJson, validateBatch } = require("./content-pipeline.cjs");

const file = process.argv[2];
if (!file) {
  process.stderr.write("Usage: npm run content:validate -- <review-batch.json>\n");
  process.exitCode = 1;
} else {
  try {
    const errors = validateBatch(readJson(file));
    if (errors.length) throw new Error(errors.map((error) => `- ${error}`).join("\n"));
    process.stdout.write("Content batch structure is valid. Review evidence, answers, tiers, and prompt wording before approval.\n");
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  }
}
