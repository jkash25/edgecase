# Edge Case: MVP Spec

A daily computer science trivia game built around rare answers. This document is the handoff for a Claude Code session: read it fully, then start with the build order in section 10. Where a decision is marked **Open**, pick a sensible default, note it in `DECISIONS.md`, and keep moving.

---

## 1. Concept

Edge Case is a Krillion-style game for everything in computer science: history, people, data structures, algorithms, operating systems, computer architecture, languages, networking, theory, and security.

Each day, every player gets the same seven open-ended prompts (e.g. "Name a sorting algorithm"). The player types an answer. The rarer the correct answer, the more points it earns. Obvious answers barely count. Players are not picking from a list, so they have to dig through what they know.

Points move the player **down the stack**, from the application layer toward silicon. The deeper you get, the better you did.

**Audience:** students and working developers. It should feel CS-native and a little nerdy, never childish.

**Inspirations (for feel, not for copying):** Krillion (rarity scoring, daily format), Wonderhop (per-answer tiers feeding a zone-climbing animation with changing backgrounds). Do not reuse their names, art, or ocean/sky themes.

## 2. MVP goals and non-goals

**Goal:** ship a playable daily game that tests whether people care, with a share card they want to post.

**In scope**
- Daily Dive: 7 prompts, one timer per prompt, same set for everyone (UTC reset)
- Open-text answers with server-side matching
- Per-answer tier reveal and points
- Descent through 8 zones driven by total score, with animated background transitions
- Result screen and a shareable stack-trace-style card (text and image)
- Local streak tracking (local storage, no account)
- Seeded content: ~30 days of prompts, hand-reviewed
- Private single-editor content dashboard for LLM-assisted review and scheduling; Supabase dashboard remains available for database operations

**Out of scope for MVP** (do not build, but do not block them architecturally)
- Accounts, friends, leaderboards
- Multiplayer modes
- Themed packs and Unlimited mode
- Archive of past days
- Native mobile apps
- Monetization

## 3. Game rules

- **Prompts per day:** 7
- **Time per prompt:** 20 seconds (**Open**: tune after playtesting)
- **Answer input:** free text; players can retry invalid answers until the timer expires
- **Invalid or unmatched answer:** does not end the prompt; unanswered prompts score 0 at timeout
- **Repeat answers:** valid answers end the prompt, so each prompt is scored once
- **Timeout:** counts as 0, with no additional penalty
- **Max score:** 700 with the current point values below

### 3.1 Answer tiers

Editors assign each accepted answer a tier before the prompt is published. Familiarity estimates can use text frequency, LLM-assisted comparison, and reviewer judgment. `tier_config` holds the points for each tier, while live answer shares are collected to inform future reviews.

| Tier | Meaning | Familiarity guidance | Points |
|---|---|---|---|
| Happy Path | The answer everyone gives | Most familiar / predictable | 10 |
| Boilerplate | Common and expected | Familiar, but not the first answer | 30 |
| Corner Case | Uncommon, needs real knowledge | Less familiar within this prompt | 60 |
| Heisenbug | Rare, few players find it | Specialist or deep cut | 85 |
| Undefined Behavior | Almost nobody gave it | Rare and satisfying to recall | 100 |

### 3.2 Descent zones

Total score maps to a zone. Zones are ordered shallow to deep. **Starting thresholds are placeholders** and should live in a single config file so they are easy to retune once real score distributions exist.

| # | Zone | Min score | Background concept |
|---|---|---|---|
| 1 | Application | 0 | Clean UI wireframes, buttons, a browser window |
| 2 | Framework | 60 | Package manifests, import statements drifting by |
| 3 | Runtime | 160 | Stack trace and heap diagram, a garbage collector sweeping |
| 4 | Kernel | 260 | Terminal text, syscalls, process table |
| 5 | Firmware | 360 | Hex dumps, BIOS-style text |
| 6 | Microarchitecture | 460 | Pipeline stages, caches and registers lighting up |
| 7 | Logic Gates | 560 | AND/OR/NOT circuit diagrams |
| 8 | Silicon | 640 | Transistors, die shot, glowing |

Design target: most casual players end in Runtime or Kernel. Silicon should take a near-perfect run.

## 4. Visual and UX direction

- **Core metaphor:** a vertical descent. The player's current depth is always visible (a depth meter or a stack of frames on the side).
- **Call stack HUD:** each submitted answer pushes a "frame" labeled with the prompt, answer, and tier. At the end of the run, the stack of frames is the shareable stack trace.
- **Per-answer reveal:** after submit, show the matched answer, its tier, points earned, and a short note about the answer (the `answers.note` field). Then animate the player's descent by the points gained.
- **Zone transitions:** when the score crosses a threshold, crossfade the background into the next zone with a short animation. This is the signature moment, so it should feel good.
- **Typography:** monospace for HUD, tier labels, and the stack trace; a clean sans for prompts.
- **Color:** dark by default. Each zone gets its own palette. Each tier gets a distinct color, and Undefined Behavior should look special (glitch effect, glow).
- **Accessibility:** respect `prefers-reduced-motion` (replace animations with simple fades), keep contrast sufficient, make the whole game keyboard-playable.
- **Mobile first:** most play will be on phones. Design for a 390px-wide viewport first.

## 5. Tech stack

| Concern | Choice |
|---|---|
| Framework | Next.js (App Router) + TypeScript |
| Styling | Tailwind CSS |
| Animation | Framer Motion; canvas or CSS layers if parallax needs it |
| Database | Supabase (Postgres) |
| Hosting | Vercel (use cron for any scheduled jobs) |
| Fuzzy matching | Fuse.js on the server |
| Share image | `@vercel/og` (or Satori) to render the stack-trace card |

Keep secrets and the full answer list **server-side only**. The client must never receive the list of valid answers.

## 6. Data model and backend

The Postgres schema is in `edge_case_schema.sql` (place it at `supabase/migrations/0001_init.sql`). Key points:

- `prompts`, `answers`, `answer_aliases`: a prompt has canonical answers with editorial tiers, source evidence, and normalized aliases
- `tier_config`: tier point values and familiarity guidance, editable without a deploy
- `daily_sets`: exactly 7 prompt IDs per UTC date
- `submissions`: every typed answer, with `answer_id` null when unmatched and the final tier/points/share saved for completed prompts
- `record_answer_submission()`: atomically records attempts, updates live counts, snapshots the share, and saves the preassigned tier

**Seeding:** each answer has a provisional `seed_weight` to help reviewers compare familiarity. It is not a live scoring input. Live counts are evidence for future tier reviews, not a way to change scores within the current daily set.

### 6.1 API routes (Next.js route handlers)

| Route | Purpose |
|---|---|
| `GET /api/daily` | Returns today's 7 prompts (text and category only, no answers), public tier points, and saved progress for the anonymous player |
| `POST /api/start` | Starts the next prompt's server-side timer or resumes its remaining time |
| `POST /api/answer` | Body: `{ promptId, input, anonId }`. Matches and records the attempt, then returns `{ matched, canonical, tier, points, note }` for accepted answers |
| `POST /api/timeout` | Records a prompt that reached its server-side time limit |
| `GET /api/result?date=` | Optional: aggregate stats for a day (can be stubbed in MVP) |

`POST /api/answer` is the heart of the game. Keep its logic in a separate, well-tested module (`lib/matching.ts`, `lib/scoring.ts`) rather than inside the route handler.

### 6.2 Answer matching

1. Normalize input: lowercase, trim, strip punctuation, collapse whitespace, basic plural handling
2. Exact lookup against `aliases.alias_norm` plus the normalized canonical name for that prompt
3. If no hit, fuzzy match (Fuse.js) against that prompt's aliases with a conservative threshold
4. If still no hit, record as unmatched (`answer_id` null) and return 0 points

Unmatched submissions are the content-growth loop: periodically review the most common unmatched inputs and add the valid ones as aliases or new answers. **Open:** exact fuzzy threshold and whether to ask the player "did you mean...?" (default: no, for MVP).

### 6.3 Tier and score computation

Before a daily set is published, editors assign a tier to every accepted answer. The `record_answer_submission()` transaction increments `answers.live_count`, computes and saves the answer's current share for analysis, and awards points from the answer's preassigned tier. Live counts help editors calibrate future sets; they do not change a tier during a published set. `seed_weight` and the `tier_config` share anchors are review guidance, not live scoring inputs.

**Fairness note:** every player answering the same published version of a prompt receives the same tier for the same answer. Tier revisions apply to a future version or reuse of that prompt, never retroactively to a completed run.

## 7. Daily system

- Day boundary is **00:00 UTC**
- The day's prompts come from `daily_sets` keyed by UTC date. If no row exists for today, fall back to a deterministic selection so the game never breaks (**Open**: simplest fallback is a seeded shuffle of `live` prompts using the date as seed)
- One play per day per player. Enforce it client-side through local storage in the MVP, and also record the `anon_id` server-side so we can detect obvious abuse later
- Streak = consecutive UTC days played, stored in local storage

## 8. Share card

- Text version (copy to clipboard), stack-trace style, spoiler-free (show tiers and depth, never the answers):

```
Edge Case #12  Depth: Kernel (280/700)
> Happy Path        10
> Corner Case       60
> Heisenbug         85
> Boilerplate       30
> Undefined Behavior 100
> Happy Path        10
> Corner Case       60
```

- Image version via an OG-image route showing the zone background, final depth, and the tier frames
- Include the site URL and a short, copyable format that pastes cleanly into X, Reddit, Discord, and iMessage

## 9. Content plan

- Target about 30 reviewed daily sets (210 prompts) before launch
- Every prompt needs a **long tail**: at least 15 to 20 valid answers, or it can never produce rare tiers. Reject prompts with fewer
- Aim for a category mix across each daily set (not seven algorithm questions in a row)
- Pipeline: draft prompts and seed weights with an LLM, then review by hand before marking a prompt `live`. Check facts, and check that aliases cover common spellings and abbreviations
- Provide a script (`scripts/import-content.ts`) that loads prompts, answers, and aliases from a JSON or CSV file, so content can be written in a spreadsheet or editor instead of raw SQL

## 10. Suggested build order

1. **Scaffold:** Next.js + TypeScript + Tailwind, ESLint, Prettier, basic CI, Supabase project and env vars
2. **Database:** apply `edge_case_schema.sql` as a migration; write the content import script and load the seed data
3. **Matching and scoring modules** with unit tests (normalization, alias hits, fuzzy hits, misses, tier mapping edge cases)
4. **API routes:** `/api/daily` and `/api/answer`
5. **Game loop UI (no fancy visuals yet):** prompt screen, countdown timer, input, tier reveal, running score, result screen. Plain styling is fine
6. **Daily system and local state:** one play per day, streak, resume if the player reloads mid-run
7. **Descent visuals:** zone backgrounds, depth meter, stack-frame HUD, transitions, reduced-motion fallback
8. **Share card:** clipboard text first, then the OG image route
9. **Polish and launch prep:** mobile pass, accessibility pass, analytics (privacy-friendly), basic rate limiting on `/api/answer`, error and empty states

Steps 1 to 6 give a playable but plain game. Do not start step 7 until that works end to end.

## 11. Quality bar

- Unit tests for matching, scoring, tier mapping, and zone mapping
- `/api/answer` is rate limited and validates all input
- No valid answers ever reach the client before they are submitted
- Works on current Safari (iOS), Chrome, and Firefox, with mobile as the primary target
- Lighthouse performance 90+ on mobile for the main game page

## 12. Open decisions

Resolve these as you go and record each in `DECISIONS.md`:

- **Name and domain:** working name is "Edge Case." Check domain and trademark availability before committing to branding
- **Timer length** and whether to add a visible pressure effect as time runs low
- **Seed prior strength** (starts at 200 virtual submissions)
- **Tier thresholds and zone thresholds:** retune after the first real playtests
- **Fuzzy matching sensitivity** and whether to add "did you mean...?"
- **Anti-cheat:** accept some cheating for the MVP (looking up answers is fine in a trivia game), but log patterns worth reviewing
- **Analytics:** which privacy-friendly tool, and which events matter (starts, completions, shares)
- **Zone visuals:** pure CSS and SVG versus canvas, based on how the transitions feel on mid-range phones
