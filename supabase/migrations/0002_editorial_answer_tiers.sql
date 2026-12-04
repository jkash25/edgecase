alter table public.answers add column if not exists tier text;
alter table public.answers add column if not exists familiarity_score numeric(5, 2);
alter table public.answers add column if not exists editorial_notes text not null default '';
alter table public.prompts add column if not exists scope_notes text not null default '';
alter table public.prompts add column if not exists exclusions text[] not null default '{}';
alter table public.prompts add column if not exists source_strategy text not null default '';

update public.answers
set tier = case
  when seed_weight >= 40 then 'Happy Path'
  when seed_weight >= 15 then 'Boilerplate'
  when seed_weight >= 6 then 'Corner Case'
  when seed_weight >= 2 then 'Heisenbug'
  else 'Undefined Behavior'
end
where tier is null;

alter table public.answers alter column tier set not null;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'answers_familiarity_score_check'
      and conrelid = 'public.answers'::regclass
  ) then
    alter table public.answers add constraint answers_familiarity_score_check
      check (familiarity_score is null or familiarity_score between 0 and 100);
  end if;
end;
$$;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'answers_tier_check'
      and conrelid = 'public.answers'::regclass
  ) then
    alter table public.answers add constraint answers_tier_check
      check (tier in ('Happy Path', 'Boilerplate', 'Corner Case', 'Heisenbug', 'Undefined Behavior'));
  end if;
end;
$$;

comment on column public.answers.tier is
  'Editorially assigned rarity tier, fixed for all players for the lifetime of this answer version.';
comment on column public.answers.seed_weight is
  'Provisional familiarity prior used in editorial review; it does not change a live answer tier.';
comment on column public.answers.live_count is
  'Accepted player submissions, used to calibrate future editorial tier decisions.';
comment on column public.answers.familiarity_score is
  'Editorial familiarity estimate from 0 (deep cut) to 100 (very familiar), with optional LLM assistance.';
comment on column public.prompts.scope_notes is
  'Internal prompt acceptance criteria used by content reviewers; never shown to players.';

create table if not exists public.answer_sources (
  id bigint generated always as identity primary key,
  prompt_id text not null,
  answer_id bigint not null,
  source_kind text not null,
  source_ref text not null,
  source_title text not null,
  evidence_note text not null default '',
  retrieved_at timestamptz not null default now(),
  foreign key (prompt_id, answer_id) references public.answers(prompt_id, id) on delete cascade,
  unique (answer_id, source_kind, source_ref)
);
alter table public.answer_sources enable row level security;
revoke all on public.answer_sources from public, anon, authenticated;
grant all on public.answer_sources to service_role;
grant usage, select on sequence public.answer_sources_id_seq to service_role;
comment on column public.tier_config.min_share is
  'Editorial calibration guidance only; this threshold is not used to score live submissions.';

create or replace function public.record_answer_submission(
  p_game_date date,
  p_prompt_id text,
  p_anon_id uuid,
  p_raw_input text,
  p_normalized_input text,
  p_answer_id bigint default null,
  p_is_timeout boolean default false,
  p_time_limit_seconds integer default 20
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_answer public.answers%rowtype;
  v_existing public.submissions%rowtype;
  v_share numeric;
  v_tier public.tier_config%rowtype;
  v_expected_prompt text;
  v_started_at timestamptz;
begin
  perform pg_advisory_xact_lock(hashtextextended(
    p_game_date::text || ':' || p_anon_id::text, 0
  ));

  if not exists (
    select 1 from public.daily_sets
    where game_date = p_game_date and prompt_id = p_prompt_id
  ) then
    raise exception 'Prompt is not part of this daily set';
  end if;

  select * into v_existing
    from public.submissions
    where game_date = p_game_date and prompt_id = p_prompt_id
      and anon_id = p_anon_id and (answer_id is not null or is_timeout)
    order by created_at desc limit 1;
  if found then
    if v_existing.answer_id is not null then
      select * into v_answer from public.answers where id = v_existing.answer_id;
      return jsonb_build_object(
        'already_answered', true,
        'matched', true,
        'canonical', v_answer.canonical,
        'note', v_answer.note,
        'tier', v_existing.tier,
        'points', v_existing.points,
        'share', v_existing.answer_share
      );
    end if;
    return jsonb_build_object(
      'already_answered', true,
      'matched', false,
      'timed_out', true,
      'canonical', null,
      'note', 'Time is up. This prompt scored zero points.',
      'tier', null,
      'points', 0
    );
  end if;

  select daily.prompt_id into v_expected_prompt
    from public.daily_sets daily
    where daily.game_date = p_game_date
      and not exists (
        select 1 from public.submissions completed
        where completed.game_date = daily.game_date
          and completed.prompt_id = daily.prompt_id
          and completed.anon_id = p_anon_id
          and (completed.answer_id is not null or completed.is_timeout)
      )
    order by daily.position
    limit 1;

  if v_expected_prompt is null or v_expected_prompt <> p_prompt_id then
    raise exception 'Answer the prompts in daily order';
  end if;

  select started_at into v_started_at
    from public.daily_prompt_starts
    where game_date = p_game_date and anon_id = p_anon_id and prompt_id = p_prompt_id;
  if v_started_at is null then
    raise exception 'Start this prompt before answering';
  end if;

  if clock_timestamp() >= v_started_at + make_interval(secs => p_time_limit_seconds) then
    insert into public.submissions (
      game_date, prompt_id, anon_id, answer_id, raw_input, normalized_input, is_timeout
    ) values (
      p_game_date, p_prompt_id, p_anon_id, null, p_raw_input, p_normalized_input, true
    );
    return jsonb_build_object(
      'already_answered', false,
      'matched', false,
      'timed_out', true,
      'canonical', null,
      'note', 'Time is up. This prompt scored zero points.',
      'tier', null,
      'points', 0
    );
  end if;

  if p_is_timeout then
    if p_answer_id is not null then
      raise exception 'A timeout cannot include a matched answer';
    end if;
    if clock_timestamp() < v_started_at + make_interval(secs => p_time_limit_seconds) then
      raise exception 'The prompt timer has not expired yet';
    end if;
    insert into public.submissions (
      game_date, prompt_id, anon_id, answer_id, raw_input, normalized_input, is_timeout
    ) values (p_game_date, p_prompt_id, p_anon_id, null, '', '', true);
    return jsonb_build_object(
      'already_answered', false,
      'matched', false,
      'timed_out', true,
      'canonical', null,
      'note', 'Time is up. This prompt scored zero points.',
      'tier', null,
      'points', 0
    );
  end if;

  if p_answer_id is not null then
    update public.answers
      set live_count = live_count + 1
      where id = p_answer_id and prompt_id = p_prompt_id
      returning * into v_answer;

    if not found then
      raise exception 'Answer does not belong to this prompt';
    end if;

    select (matched.seed_weight + matched.live_count)::numeric /
      nullif(totals.total_weight, 0)
      into v_share
      from public.answers matched
      cross join (
        select sum(seed_weight + live_count) as total_weight
        from public.answers
        where prompt_id = p_prompt_id
      ) totals
      where matched.id = p_answer_id and matched.prompt_id = p_prompt_id;

    select * into v_tier
      from public.tier_config
      where tier = v_answer.tier;
    if not found then
      raise exception 'The answer tier is missing from tier_config';
    end if;

    insert into public.submissions (
      game_date, prompt_id, anon_id, answer_id, raw_input, normalized_input,
      tier, points, answer_share
    ) values (
      p_game_date, p_prompt_id, p_anon_id, p_answer_id, p_raw_input, p_normalized_input,
      v_answer.tier, v_tier.points, v_share
    );

    return jsonb_build_object(
      'already_answered', false,
      'matched', true,
      'canonical', v_answer.canonical,
      'note', v_answer.note,
      'tier', v_answer.tier,
      'points', v_tier.points,
      'share', v_share
    );
  end if;

  insert into public.submissions (
    game_date, prompt_id, anon_id, answer_id, raw_input, normalized_input
  ) values (
    p_game_date, p_prompt_id, p_anon_id, null, p_raw_input, p_normalized_input
  );

  return jsonb_build_object(
    'already_answered', false,
    'matched', false,
    'canonical', null,
    'note', 'We do not recognize that answer yet. Try another while time remains.',
    'tier', null,
    'points', 0
  );
end;
$$;
