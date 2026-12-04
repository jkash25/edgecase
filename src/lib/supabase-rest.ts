import { normalizeAnswer } from "@/lib/matching";

type SupabaseConfig = { url: string; serviceRoleKey: string };

export type PublicPrompt = { id: string; text: string; category: string };
export type PublicTier = { tier: string; points: number };

export type StoredAnswer = {
  id: number;
  canonical: string;
  note: string;
  aliases: { alias_norm: string }[];
};

export type StoredPrompt = PublicPrompt & { answers: StoredAnswer[] };
export type SavedPromptResult = {
  promptId: string;
  tier: string | null;
  points: number;
  timedOut: boolean;
  canonical: string | null;
  note: string | null;
};

export const promptTimeLimitSeconds = 20;

function getConfig(): SupabaseConfig | null {
  const url = process.env.SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url && !serviceRoleKey) return null;
  if (!url || !serviceRoleKey) {
    throw new Error("Set both SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.");
  }
  return { url: url.replace(/\/$/, ""), serviceRoleKey };
}

export function hasSupabaseConfig() {
  const hasUrl = Boolean(process.env.SUPABASE_URL);
  const hasKey = Boolean(process.env.SUPABASE_SERVICE_ROLE_KEY);
  if (hasUrl !== hasKey) throw new Error("Set both SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.");
  return hasUrl && hasKey;
}

async function requestSupabase<T>(path: string, init: RequestInit = {}): Promise<T> {
  const config = getConfig();
  if (!config) throw new Error("Supabase is not configured.");
  const response = await fetch(`${config.url}/rest/v1/${path}`, {
    ...init,
    cache: "no-store",
    headers: {
      apikey: config.serviceRoleKey,
      Authorization: `Bearer ${config.serviceRoleKey}`,
      "Content-Type": "application/json",
      ...init.headers,
    },
  });

  if (!response.ok) {
    const detail = await response.text();
    console.error("Supabase request failed", response.status, detail);
    throw new Error("The game service is temporarily unavailable.");
  }

  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

function dateSeededOrder(date: string, prompts: PublicPrompt[]) {
  function hash(value: string) {
    let result = 2166136261;
    for (const character of value) {
      result ^= character.charCodeAt(0);
      result = Math.imul(result, 16777619);
    }
    return result >>> 0;
  }
  return [...prompts].sort((left, right) => hash(`${date}:${left.id}`) - hash(`${date}:${right.id}`));
}

export function currentGameDate() {
  return new Date().toISOString().slice(0, 10);
}

export async function loadDailyPrompts(date = currentGameDate()): Promise<PublicPrompt[]> {
  const currentSet = await requestSupabase<{ position: number; prompt_id: string }[]>(
    `daily_sets?select=position,prompt_id&game_date=eq.${date}&order=position.asc`,
  );

  if (currentSet.length === 0) {
    const [livePrompts, scheduledForLater] = await Promise.all([
      requestSupabase<PublicPrompt[]>("prompts?select=id,text,category&status=eq.live"),
      requestSupabase<{ prompt_id: string }[]>(`daily_sets?select=prompt_id&game_date=gt.${date}`),
    ]);
    const reservedPromptIds = new Set(scheduledForLater.map((row) => row.prompt_id));
    const availablePrompts = livePrompts.filter((prompt) => !reservedPromptIds.has(prompt.id));
    if (availablePrompts.length < 7) {
      throw new Error("At least seven live prompts are needed to start the daily dive.");
    }
    const chosen = dateSeededOrder(date, availablePrompts).slice(0, 7);
    await requestSupabase<undefined>("daily_sets?on_conflict=game_date,position", {
      method: "POST",
      headers: { Prefer: "resolution=ignore-duplicates,return=minimal" },
      body: JSON.stringify(chosen.map((prompt, index) => ({
        game_date: date,
        position: index + 1,
        prompt_id: prompt.id,
      }))),
    });
  } else if (currentSet.length !== 7) {
    throw new Error("Today's daily set is incomplete. Complete all seven editorial schedule slots first.");
  }

  const rows = await requestSupabase<{ position: number; prompt: PublicPrompt | null }[]>(
    `daily_sets?select=position,prompt:prompts(id,text,category)&game_date=eq.${date}&order=position.asc`,
  );
  if (rows.length !== 7 || rows.some((row) => !row.prompt)) {
    throw new Error("Today's daily set could not be loaded.");
  }
  return rows.map((row) => row.prompt as PublicPrompt);
}

export async function loadPublicTiers(): Promise<PublicTier[]> {
  return requestSupabase<PublicTier[]>("tier_config?select=tier,points&order=points.asc");
}

export async function loadPlayerProgress(
  date: string,
  anonId: string,
  promptOrder: string[],
): Promise<SavedPromptResult[]> {
  const rows = await requestSupabase<{
    prompt_id: string;
    answer_id: number | null;
    tier: string | null;
    points: number;
    is_timeout: boolean;
  }[]>(`submissions?select=prompt_id,answer_id,tier,points,is_timeout&game_date=eq.${date}&anon_id=eq.${anonId}&order=created_at.asc`);
  const finished = rows.filter((row) => row.answer_id !== null || row.is_timeout);
  const answerIds = [...new Set(finished.flatMap((row) => row.answer_id === null ? [] : [row.answer_id]))];
  const answerById = new Map<number, { canonical: string; note: string }>();

  if (answerIds.length > 0) {
    const answers = await requestSupabase<{ id: number; canonical: string; note: string }[]>(
      `answers?select=id,canonical,note&id=in.(${answerIds.join(",")})`,
    );
    for (const answer of answers) answerById.set(answer.id, answer);
  }

  return finished
    .sort((left, right) => promptOrder.indexOf(left.prompt_id) - promptOrder.indexOf(right.prompt_id))
    .map((row) => {
      const answer = row.answer_id === null ? undefined : answerById.get(row.answer_id);
      return {
        promptId: row.prompt_id,
        tier: row.tier,
        points: row.points,
        timedOut: row.is_timeout,
        canonical: answer?.canonical ?? null,
        note: answer?.note ?? null,
      };
    });
}

export async function isPromptInDailySet(promptId: string, date = currentGameDate()) {
  const rows = await requestSupabase<{ prompt_id: string }[]>(
    `daily_sets?select=prompt_id&game_date=eq.${date}&prompt_id=eq.${encodeURIComponent(promptId)}&limit=1`,
  );
  return rows.length === 1;
}

export async function loadStoredPrompt(promptId: string): Promise<StoredPrompt | null> {
  const rows = await requestSupabase<StoredPrompt[]>(
    `prompts?select=id,text,category,answers(id,canonical,note,aliases:answer_aliases(alias_norm))&id=eq.${encodeURIComponent(promptId)}&status=eq.live&limit=1`,
  );
  return rows[0] ?? null;
}

export async function saveSubmission(input: {
  date: string;
  promptId: string;
  anonId: string;
  rawInput: string;
  answerId: number | null;
  timedOut?: boolean;
}) {
  const result = await requestSupabase<Record<string, unknown>>("rpc/record_answer_submission", {
    method: "POST",
    body: JSON.stringify({
      p_game_date: input.date,
      p_prompt_id: input.promptId,
      p_anon_id: input.anonId,
      p_raw_input: input.rawInput,
      p_normalized_input: normalizeAnswer(input.rawInput),
      p_answer_id: input.answerId,
      p_is_timeout: Boolean(input.timedOut),
      p_time_limit_seconds: promptTimeLimitSeconds,
    }),
  });
  return result;
}

export async function startDailyPrompt(input: { date: string; promptId: string; anonId: string }) {
  return requestSupabase<Record<string, unknown>>("rpc/start_daily_prompt", {
    method: "POST",
    body: JSON.stringify({
      p_game_date: input.date,
      p_prompt_id: input.promptId,
      p_anon_id: input.anonId,
      p_time_limit_seconds: promptTimeLimitSeconds,
    }),
  });
}
