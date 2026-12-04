# Edge Case

A daily computer science trivia game about the answers people don't think of first. This starter is focused on the playable round: seven prompts, a short timer, rarity-tier reveals, a descent through the stack, and a spoiler-free result card.

## Run locally

```bash
npm install
npm run dev
```

Open [http://localhost:3000](http://localhost:3000).

## Backend setup

The app uses Supabase when both server-only variables below are set. Without them, it stays in local preview mode and uses the curated demo data.

1. Create a Supabase project and copy `.env.example` to `.env.local`.
2. Set `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` in `.env.local`. Never use a `NEXT_PUBLIC_` prefix for the service key.
3. Run `supabase/migrations/0001_init.sql`, `supabase/migrations/0002_editorial_answer_tiers.sql`, and `supabase/migrations/0003_admin_content_workflow.sql` in the Supabase SQL editor.
4. Run `npm run content:import` to import the reviewed demo prompts, answers, and aliases.
5. Start the app with `npm run dev`.

## Prompt and answer authoring pipeline

The content pipeline keeps model output out of the live game until an editor approves it. It supports Wikidata SPARQL and editor-supplied structured records as candidate sources, then uses OpenAI's Responses API with strict JSON Schema output to draft prompt and answer candidates. The model must cite exact records from the source bundle; generated rarity is only an editorial estimate, not a corpus measurement.

1. Set `OPENAI_API_KEY` and `OPENAI_MODEL` in `.env.local` (in addition to the Supabase values for importing).
2. Copy and adapt `content/briefs/programming-languages.json`, including a narrow scope, exclusions, and one or more source queries. Use `wikidata_sparql` for a SPARQL query or `editorial_records` for records curated from textbooks, specifications, or other references.
3. Fetch a dated source snapshot: `npm run content:fetch-sources -- content/briefs/programming-languages.json`.
4. Generate a review batch: `npm run content:generate -- content/briefs/programming-languages.json content/source-bundles/programming-languages.json`.
5. Edit the batch in `content/review/`. Check every answer against its cited record, fix aliases and notes, and verify the suggested tier. A prompt needs at least 15 reviewed answers. Mark exactly one prompt candidate with `"approved": true`.
6. Validate and import: `npm run content:validate -- content/review/<batch>.json`, then `npm run content:import-approved -- content/review/<batch>.json`.

Importing sets the selected prompt live and stores its accepted answers, aliases, fixed tier, familiarity estimate, editorial notes, and source provenance in Supabase. Keep credentials in `.env.local`; generated batches are not published automatically. Wikidata's classifications can be incomplete, so source membership is evidence to review rather than automatic proof that an answer fits the prompt.

## Editorial dashboard

The production-style editorial dashboard is available at `/admin`. Set `ADMIN_PASSWORD` and a random `ADMIN_SESSION_SECRET` (at least 32 characters) in the server environment, plus `OPENAI_API_KEY`, `OPENAI_MODEL`, and the Supabase server credentials. Run migration `0003_admin_content_workflow.sql` before using it. The dashboard can generate directly from a JSON brief, upload a batch created by the local CLI, edit a prompt candidate and its full answer/evidence JSON, and approve it into a date and slot. The approval RPC imports the prompt, reviewed answer bank, aliases, sources, and scheduled slot in one database transaction. A date needs seven unique slots before the game can load it; incomplete scheduled dates fail closed instead of being filled with random prompts. Future scheduled prompts are excluded from earlier auto-generated daily sets.

This first admin login is a single shared password intended for a one-editor MVP. Use a strong unique password and keep the session secret private. Before adding multiple editors, replace it with individual Supabase Auth accounts and role-based access.

The first `/api/daily` request creates a stable, date-seeded UTC set from live prompts when that day has no set yet. `/api/start` starts or resumes a server-timed prompt; `/api/answer` records every typed attempt and locks in valid answers; `/api/timeout` records expired prompts. Answer aliases are only read by the server. Each accepted answer has an editorially assigned tier that stays fixed for all players; Postgres atomically records the submission and updates live counts for future tier reviews. Saved results let a page reload resume the daily dive.

## Current preview

- The prompt set and estimated rarity tiers are sample content in `src/lib/demo-content.ts`.
- `/api/daily` sends prompt text, categories, public tier labels, and the anonymous player's saved progress. The accepted answer bank and aliases stay server-side.
- `/api/answer` matches canonical names and curated aliases, with conservative typo tolerance. Accepted answers keep their editorial tier; live counts inform future reviews. Without Supabase, the preview uses the same fixed sample tiers.
- The anonymous player ID is kept in local storage. Account and streak persistence remain future steps. Without Supabase configured, the local preview uses fixed sample tiers and does not persist round progress.

## Checks

```bash
npm run lint
npm run build
```
