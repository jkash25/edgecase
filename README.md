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
3. Run `supabase/migrations/0001_init.sql` in the Supabase SQL editor.
4. Run `npm run content:import` to import the reviewed demo prompts, answers, and aliases.
5. Start the app with `npm run dev`.

The first `/api/daily` request creates a stable, date-seeded UTC set from live prompts when that day has no set yet. `/api/start` starts or resumes a server-timed prompt; `/api/answer` records every typed attempt and locks in valid answers; `/api/timeout` records expired prompts. Answer aliases are only read by the server. Valid answer counts and tier selection happen atomically in Postgres, and the resulting score is saved so a page reload can resume the daily dive.

## Current preview

- The prompt set and estimated rarity tiers are sample content in `src/lib/demo-content.ts`.
- `/api/daily` sends prompt text and categories only. Answer aliases stay in the server-side answer route.
- `/api/answer` matches canonical names and curated aliases, with conservative typo tolerance. When Supabase is configured, it records attempts and calculates tiers from seed weights blended with live counts. Without Supabase, it uses fixed sample tiers.
- The anonymous player ID is kept in local storage. Account and streak persistence remain future steps. Without Supabase configured, the local preview uses fixed sample tiers and does not persist round progress.

## Checks

```bash
npm run lint
npm run build
```
