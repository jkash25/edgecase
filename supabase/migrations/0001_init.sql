create extension if not exists pgcrypto;

create table if not exists public.prompts (
  id text primary key,
  text text not null,
  category text not null,
  status text not null default 'draft' check (status in ('draft', 'live', 'retired')),
  created_at timestamptz not null default now()
);

create table if not exists public.answers (
  id bigint generated always as identity primary key,
  prompt_id text not null references public.prompts(id) on delete cascade,
  canonical text not null,
  note text not null default '',
  seed_weight numeric(12, 4) not null default 1 check (seed_weight >= 0),
  live_count bigint not null default 0 check (live_count >= 0),
  created_at timestamptz not null default now(),
  unique (prompt_id, canonical),
  unique (prompt_id, id)
);

create table if not exists public.answer_aliases (
  prompt_id text not null,
  answer_id bigint not null,
  alias_norm text not null,
  primary key (prompt_id, alias_norm),
  foreign key (prompt_id, answer_id) references public.answers(prompt_id, id) on delete cascade
);

create table if not exists public.tier_config (
  tier text primary key check (tier in ('Happy Path', 'Boilerplate', 'Corner Case', 'Heisenbug', 'Undefined Behavior')),
  min_share numeric(8, 6) not null check (min_share between 0 and 1),
  points integer not null check (points between 0 and 100)
);

insert into public.tier_config (tier, min_share, points) values
  ('Happy Path', 0.25, 10),
  ('Boilerplate', 0.08, 30),
  ('Corner Case', 0.02, 60),
  ('Heisenbug', 0.005, 85),
  ('Undefined Behavior', 0, 100)
on conflict (tier) do update set min_share = excluded.min_share, points = excluded.points;

create table if not exists public.daily_sets (
  game_date date not null,
  position smallint not null check (position between 1 and 7),
  prompt_id text not null references public.prompts(id),
  created_at timestamptz not null default now(),
  primary key (game_date, position),
  unique (game_date, prompt_id)
);

create table if not exists public.submissions (
  id bigint generated always as identity primary key,
  game_date date not null,
  prompt_id text not null references public.prompts(id),
  anon_id uuid not null,
  answer_id bigint,
  raw_input text not null,
  normalized_input text not null,
  tier text check (tier is null or tier in ('Happy Path', 'Boilerplate', 'Corner Case', 'Heisenbug', 'Undefined Behavior')),
  points integer not null default 0 check (points between 0 and 100),
  answer_share numeric(10, 8),
  is_timeout boolean not null default false,
  created_at timestamptz not null default now(),
  foreign key (prompt_id, answer_id) references public.answers(prompt_id, id)
);

create table if not exists public.daily_prompt_starts (
  game_date date not null,
  anon_id uuid not null,
  prompt_id text not null,
  started_at timestamptz not null default now(),
  primary key (game_date, anon_id, prompt_id),
  foreign key (game_date, prompt_id) references public.daily_sets(game_date, prompt_id) on delete cascade
);

create index if not exists submissions_lookup_idx
  on public.submissions (game_date, prompt_id, anon_id, created_at);
create index if not exists submissions_unmatched_idx
  on public.submissions (game_date, prompt_id, created_at)
  where answer_id is null;
create unique index if not exists submissions_one_valid_answer_idx
  on public.submissions (game_date, prompt_id, anon_id)
  where answer_id is not null;
create unique index if not exists submissions_one_timeout_idx
  on public.submissions (game_date, prompt_id, anon_id)
  where is_timeout;

alter table public.prompts enable row level security;
alter table public.answers enable row level security;
alter table public.answer_aliases enable row level security;
alter table public.tier_config enable row level security;
alter table public.daily_sets enable row level security;
alter table public.submissions enable row level security;
alter table public.daily_prompt_starts enable row level security;

revoke all on public.prompts, public.answers, public.answer_aliases,
  public.tier_config, public.daily_sets, public.submissions from public, anon, authenticated;
revoke all on public.daily_prompt_starts from public, anon, authenticated;
grant all on public.prompts, public.answers, public.answer_aliases,
  public.tier_config, public.daily_sets, public.submissions, public.daily_prompt_starts to service_role;
grant usage on schema public to service_role;

create or replace function public.start_daily_prompt(
  p_game_date date,
  p_prompt_id text,
  p_anon_id uuid,
  p_time_limit_seconds integer default 20
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_expected_prompt text;
  v_started_at timestamptz;
  v_seconds_left integer;
begin
  if p_time_limit_seconds < 1 or p_time_limit_seconds > 120 then
    raise exception 'Invalid prompt time limit';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_game_date::text || ':' || p_anon_id::text, 0));

  if exists (
    select 1 from public.submissions
    where game_date = p_game_date and prompt_id = p_prompt_id
      and anon_id = p_anon_id and (answer_id is not null or is_timeout)
  ) then
    return jsonb_build_object('already_completed', true);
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
    raise exception 'Prompts must be played in daily order';
  end if;

  insert into public.daily_prompt_starts (game_date, anon_id, prompt_id)
    values (p_game_date, p_anon_id, p_prompt_id)
    on conflict (game_date, anon_id, prompt_id) do nothing;

  select started_at into v_started_at
    from public.daily_prompt_starts
    where game_date = p_game_date and anon_id = p_anon_id and prompt_id = p_prompt_id;

  v_seconds_left := greatest(0, ceil(extract(epoch from (
    v_started_at + make_interval(secs => p_time_limit_seconds) - clock_timestamp()
  )))::integer);

  if v_seconds_left = 0 then
    insert into public.submissions (
      game_date, prompt_id, anon_id, answer_id, raw_input, normalized_input, is_timeout
    ) values (p_game_date, p_prompt_id, p_anon_id, null, '', '', true)
    on conflict (game_date, prompt_id, anon_id) where is_timeout do nothing;
    return jsonb_build_object('timed_out', true, 'seconds_left', 0);
  end if;

  return jsonb_build_object('timed_out', false, 'seconds_left', v_seconds_left);
end;
$$;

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
      where v_share >= min_share
      order by min_share desc
      limit 1;

    insert into public.submissions (
      game_date, prompt_id, anon_id, answer_id, raw_input, normalized_input,
      tier, points, answer_share
    ) values (
      p_game_date, p_prompt_id, p_anon_id, p_answer_id, p_raw_input, p_normalized_input,
      v_tier.tier, v_tier.points, v_share
    );

    return jsonb_build_object(
      'already_answered', false,
      'matched', true,
      'canonical', v_answer.canonical,
      'note', v_answer.note,
      'tier', v_tier.tier,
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
    'note', 'That answer is not in the answer set yet. Try another while time remains.',
    'tier', null,
    'points', 0
  );
end;
$$;

revoke all on function public.start_daily_prompt(date, text, uuid, integer) from public, anon, authenticated;
grant execute on function public.start_daily_prompt(date, text, uuid, integer) to service_role;
revoke all on function public.record_answer_submission(date, text, uuid, text, text, bigint, boolean, integer) from public, anon, authenticated;
grant execute on function public.record_answer_submission(date, text, uuid, text, text, bigint, boolean, integer) to service_role;

grant usage, select on all sequences in schema public to service_role;
