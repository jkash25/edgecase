create table if not exists public.content_batches (
  id uuid primary key default gen_random_uuid(),
  brief_id text not null,
  model text not null,
  content jsonb not null,
  status text not null default 'review' check (status in ('review', 'scheduled', 'complete')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.content_batches enable row level security;
revoke all on public.content_batches from public, anon, authenticated;
grant all on public.content_batches to service_role;

create or replace function public.admin_schedule_content_candidate(
  p_batch_id uuid,
  p_candidate_id text,
  p_game_date date,
  p_position smallint
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_batch public.content_batches%rowtype;
  v_candidate jsonb;
  v_answer jsonb;
  v_source jsonb;
  v_answer_id bigint;
  v_tier text;
  v_seed_weight numeric;
  v_alias text;
  v_alias_norm text;
  v_candidate_count integer;
  v_result jsonb;
begin
  if p_game_date < (now() at time zone 'UTC')::date then
    raise exception 'Cannot schedule a prompt in the past';
  end if;
  if p_position < 1 or p_position > 7 then
    raise exception 'Position must be between 1 and 7';
  end if;

  select * into v_batch from public.content_batches where id = p_batch_id for update;
  if not found then raise exception 'Review batch not found'; end if;
  select candidate.value into v_candidate
    from jsonb_array_elements(v_batch.content->'candidates') as candidate(value)
    where candidate.value->>'id' = p_candidate_id
    limit 1;
  if v_candidate is null then raise exception 'Prompt candidate not found in batch'; end if;
  if v_candidate->>'status' = 'scheduled' then raise exception 'Prompt candidate is already scheduled'; end if;
  if coalesce(jsonb_array_length(v_candidate->'answers'), 0) < 15 then
    raise exception 'At least 15 reviewed answers are required';
  end if;
  if exists (
    select 1 from public.daily_sets
    where game_date = p_game_date and (position = p_position or prompt_id = p_candidate_id)
  ) then
    raise exception 'That date or prompt is already scheduled';
  end if;
  if exists (select 1 from public.prompts where id = p_candidate_id) then
    raise exception 'Prompt ID already exists; generate a unique candidate ID';
  end if;

  insert into public.prompts (id, text, category, status, scope_notes, exclusions, source_strategy)
  values (
    p_candidate_id, v_candidate->>'text', v_candidate->>'category', 'live',
    coalesce(v_candidate->>'scopeNotes', ''),
    coalesce(array(select jsonb_array_elements_text(v_candidate->'exclusions')), '{}'),
    'Admin-approved batch ' || v_batch.brief_id || ': ' || coalesce(v_candidate->>'editorialRationale', '')
  )
  ;

  delete from public.answer_aliases where prompt_id = p_candidate_id;
  for v_answer in select value from jsonb_array_elements(v_candidate->'answers')
  loop
    if coalesce(jsonb_array_length(v_answer->'sources'), 0) = 0 then
      raise exception 'Every accepted answer needs at least one source citation';
    end if;
    v_tier := v_answer->>'suggestedTier';
    if v_tier not in ('Happy Path', 'Boilerplate', 'Corner Case', 'Heisenbug', 'Undefined Behavior') then
      raise exception 'Invalid rarity tier: %', v_tier;
    end if;
    v_seed_weight := case v_tier
      when 'Happy Path' then 50 when 'Boilerplate' then 20 when 'Corner Case' then 8
      when 'Heisenbug' then 3 else 1 end;
    insert into public.answers (prompt_id, canonical, note, tier, familiarity_score, editorial_notes, seed_weight)
    values (
      p_candidate_id, v_answer->>'canonical', coalesce(v_answer->>'note', ''), v_tier,
      nullif(v_answer->>'familiarityScore', '')::numeric,
      concat_ws(' ', nullif(v_answer->>'familiarityRationale', ''), nullif(v_answer->>'editorialNotes', '')),
      v_seed_weight
    )
    on conflict (prompt_id, canonical) do update set
      note = excluded.note, tier = excluded.tier, familiarity_score = excluded.familiarity_score,
      editorial_notes = excluded.editorial_notes, seed_weight = excluded.seed_weight
    returning id into v_answer_id;

    for v_alias in
      select v_answer->>'canonical'
      union all select jsonb_array_elements_text(coalesce(v_answer->'aliases', '[]'::jsonb))
    loop
      v_alias_norm := lower(trim(regexp_replace(regexp_replace(v_alias, '[^[:alnum:][:space:]]', ' ', 'g'), '[[:space:]]+', ' ', 'g')));
      if v_alias_norm = '' then raise exception 'Answer has an empty alias'; end if;
      if exists (
        select 1 from public.answer_aliases existing
        where existing.prompt_id = p_candidate_id and existing.alias_norm = v_alias_norm
          and existing.answer_id <> v_answer_id
      ) then
        raise exception 'Answer aliases overlap after normalization: %', v_alias;
      end if;
      insert into public.answer_aliases (prompt_id, answer_id, alias_norm)
      values (p_candidate_id, v_answer_id, v_alias_norm)
      on conflict (prompt_id, alias_norm) do update set answer_id = excluded.answer_id;
    end loop;

    for v_source in select value from jsonb_array_elements(coalesce(v_answer->'sources', '[]'::jsonb))
    loop
      insert into public.answer_sources (prompt_id, answer_id, source_kind, source_ref, source_title, evidence_note, retrieved_at)
      values (
        p_candidate_id, v_answer_id, v_source->>'kind', v_source->>'ref',
        v_source->>'title', coalesce(v_source->>'evidenceNote', ''),
        coalesce(nullif(v_source->>'retrievedAt', '')::timestamptz, now())
      ) on conflict (answer_id, source_kind, source_ref) do update
        set source_title = excluded.source_title, evidence_note = excluded.evidence_note, retrieved_at = excluded.retrieved_at;
    end loop;
  end loop;

  insert into public.daily_sets (game_date, position, prompt_id)
    values (p_game_date, p_position, p_candidate_id);

  select jsonb_agg(
    case when item->>'id' = p_candidate_id then
      item || jsonb_build_object('approved', true, 'status', 'scheduled', 'scheduledDate', p_game_date, 'scheduledPosition', p_position)
    else item end order by ordinal
  ) into v_result
  from jsonb_array_elements(v_batch.content->'candidates') with ordinality as candidates(item, ordinal);

  select count(*) into v_candidate_count
    from jsonb_array_elements(v_result) as candidates(item)
    where item->>'status' <> 'scheduled';
  update public.content_batches set
    content = jsonb_set(v_batch.content, '{candidates}', v_result),
    status = case when v_candidate_count = 0 then 'complete' else 'review' end,
    updated_at = now()
  where id = p_batch_id;

  return jsonb_build_object('promptId', p_candidate_id, 'gameDate', p_game_date, 'position', p_position);
end;
$$;

revoke all on function public.admin_schedule_content_candidate(uuid, text, date, smallint) from public, anon, authenticated;
grant execute on function public.admin_schedule_content_candidate(uuid, text, date, smallint) to service_role;
