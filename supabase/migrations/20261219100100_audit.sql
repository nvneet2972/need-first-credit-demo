-- Append-only, hash-chained audit log, one chain per demo session.
-- Rows are written by AFTER triggers on the business tables, in the same
-- transaction as the change (D19). The chain position and hashes are computed
-- here in the database, never in the app (D4 revised by D15, D26, CF3, CF5).
--
-- Stated limit: the chain makes app-level tampering detectable. A database
-- owner could rewrite a whole chain consistently; anchoring the head hash
-- outside the database is a pilot item (TODOS.md).

create table public.audit_events (
  seq bigint generated always as identity primary key, -- row id only; chain order is chain_pos
  demo_session_id uuid not null references public.demo_sessions (id),
  chain_pos bigint not null,
  case_id uuid references public.cases (id),
  event_type text not null,
  payload jsonb not null default '{}', -- never the customer's verbatim words (D20)
  actor_user_id text,
  acting_role text,
  created_at timestamptz not null,
  hash_v smallint not null default 1,
  prev_hash text not null,
  row_hash text not null,
  unique (demo_session_id, chain_pos)
);

create index audit_events_case_id_idx on public.audit_events (case_id);
alter table public.audit_events enable row level security;

-- Hash format v1. NULL-safe, '|'-delimited, UTC with a fixed format, and
-- byte-exact (convert_to before sha256). jsonb::text has a canonical key order.
create function public.audit_row_hash(
  p_prev text, p_pos bigint, p_case uuid, p_type text, p_payload jsonb,
  p_actor text, p_role text, p_created timestamptz
) returns text
language sql stable set search_path = pg_catalog as $$
  select encode(sha256(convert_to(concat_ws('|',
    p_prev,
    p_pos::text,
    coalesce(p_case::text, '-'),
    p_type,
    p_payload::text,
    coalesce(p_actor, '-'),
    coalesce(p_role, '-'),
    to_char(p_created at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US')
  ), 'UTF8')), 'hex')
$$;

-- BEFORE INSERT: take the session's chain head with one UPDATE … RETURNING.
-- The row lock it takes (FOR NO KEY UPDATE) serialises writers on the session
-- and does not conflict with the KEY SHARE locks of foreign-key inserts, so it
-- cannot deadlock with case inserts (D15). Positions are gap-free.
create function public.audit_chain_before_insert() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_pos bigint;
  v_prev text;
begin
  perform set_config('app.chain_writer', 'on', true);
  update public.demo_sessions
     set chain_head_pos = chain_head_pos + 1
   where id = new.demo_session_id
  returning chain_head_pos, chain_head_hash into v_pos, v_prev;
  if not found then
    raise exception 'AUDIT: unknown demo session %', new.demo_session_id;
  end if;

  new.chain_pos := v_pos;
  new.prev_hash := v_prev;
  new.created_at := clock_timestamp();
  new.hash_v := 1;
  new.row_hash := public.audit_row_hash(v_prev, v_pos, new.case_id, new.event_type, new.payload,
                                        new.actor_user_id, new.acting_role, new.created_at);

  update public.demo_sessions set chain_head_hash = new.row_hash where id = new.demo_session_id;
  perform set_config('app.chain_writer', '', true);
  return new;
end
$$;

create trigger audit_events_chain
  before insert on public.audit_events
  for each row execute function public.audit_chain_before_insert();

-- Append-only: UPDATE and DELETE raise per row, TRUNCATE raises per statement.
create function public.audit_events_immutable() returns trigger
language plpgsql as $$
begin
  raise exception 'IMMUTABLE: audit_events is append-only (% refused)', tg_op;
end
$$;

create trigger audit_events_no_update_delete
  before update or delete on public.audit_events
  for each row execute function public.audit_events_immutable();

create trigger audit_events_no_truncate
  before truncate on public.audit_events
  for each statement execute function public.audit_events_immutable();

-- The chain head on demo_sessions changes only inside the chain trigger.
create function public.demo_sessions_guard() returns trigger
language plpgsql as $$
begin
  if tg_op = 'INSERT' then
    new.chain_head_pos := 0;
    new.chain_head_hash := 'GENESIS';
    return new;
  end if;
  if tg_op = 'DELETE' then
    raise exception 'IMMUTABLE: demo sessions are archived, never deleted';
  end if;
  if (new.chain_head_pos, new.chain_head_hash) is distinct from (old.chain_head_pos, old.chain_head_hash)
     and coalesce(current_setting('app.chain_writer', true), '') <> 'on' then
    raise exception 'IMMUTABLE: the audit chain head changes only when an audit event is written';
  end if;
  if new.id <> old.id or new.created_by <> old.created_by or new.started_at <> old.started_at then
    raise exception 'IMMUTABLE: demo session identity fields cannot change';
  end if;
  return new;
end
$$;

create trigger demo_sessions_guard
  before insert or update or delete on public.demo_sessions
  for each row execute function public.demo_sessions_guard();

-- Writes one audit event as the actor set by _begin() for this transaction.
create function public._audit(p_session uuid, p_case uuid, p_type text, p_payload jsonb)
returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_actor text := nullif(current_setting('app.actor_id', true), '');
  v_role text := nullif(current_setting('app.acting_role', true), '');
begin
  if v_actor is null or v_role is null then
    raise exception 'AUDIT: no actor for this write; writes go through the RPC functions';
  end if;
  insert into public.audit_events (demo_session_id, chain_pos, case_id, event_type, payload,
                                   actor_user_id, acting_role, created_at, prev_hash, row_hash)
  values (p_session, 0, p_case, p_type, coalesce(p_payload, '{}'), v_actor, v_role, clock_timestamp(), '', '');
end
$$;

-- AFTER trigger on business tables: one audit event per change, in the same
-- transaction. Large or sensitive columns are left out of the payload.
create function public.audit_capture() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_row jsonb;
  v_session uuid;
  v_case uuid;
  v_type text;
  v_payload jsonb;
begin
  v_row := to_jsonb(case when tg_op = 'DELETE' then old else new end);

  if tg_table_name = 'demo_sessions' then
    v_session := (v_row ->> 'id')::uuid;
  elsif tg_table_name = 'cases' then
    v_case := (v_row ->> 'id')::uuid;
    v_session := (v_row ->> 'demo_session_id')::uuid;
  else
    v_case := (v_row ->> 'case_id')::uuid;
    if v_case is null and tg_table_name <> 'requirement_texts' then
      return null; -- the global baseline policy belongs to no session's chain
    end if;
    if tg_table_name = 'requirement_texts' then
      select r.case_id into v_case from public.requirements r where r.id = (v_row ->> 'requirement_row_id')::uuid;
    end if;
    select c.demo_session_id into v_session from public.cases c where c.id = v_case;
  end if;

  v_type := case
    when tg_op = 'INSERT' then tg_argv[0]
    when tg_op = 'DELETE' then tg_argv[1]
    when tg_table_name = 'demo_sessions' then 'demo_session_updated'
    else tg_argv[1] || '_' || (v_row ->> 'status')
  end;

  if tg_table_name = 'requirement_texts' then
    v_payload := jsonb_build_object(
      'requirement_row_id', v_row ->> 'requirement_row_id',
      'verbatim_sha256', encode(sha256(convert_to(v_row ->> 'verbatim', 'UTF8')), 'hex'));
  else
    v_payload := v_row - array['payload', 'document', 'sheet', 'products', 'decision', 'notice',
                               'chain_head_pos', 'chain_head_hash'];
  end if;

  perform public._audit(v_session, v_case, v_type, v_payload);
  return null;
end
$$;

create trigger audit_demo_sessions after insert on public.demo_sessions
  for each row execute function public.audit_capture('demo_session_started');
create trigger audit_demo_sessions_update after update of archived_at, clock_offset_days on public.demo_sessions
  for each row execute function public.audit_capture('demo_session_started', 'demo_session_updated');
create trigger audit_cases after insert on public.cases
  for each row execute function public.audit_capture('case_opened');
create trigger audit_cases_status after update of status on public.cases
  for each row execute function public.audit_capture('case_opened', 'case');
create trigger audit_requirements after insert on public.requirements
  for each row execute function public.audit_capture('requirement_drafted');
create trigger audit_requirements_status after update of status on public.requirements
  for each row execute function public.audit_capture('requirement_drafted', 'requirement');
create trigger audit_requirement_texts after insert or delete on public.requirement_texts
  for each row execute function public.audit_capture('verbatim_text_stored', 'verbatim_text_deleted');
create trigger audit_need_lines after insert on public.need_lines
  for each row execute function public.audit_capture('need_line_recorded');
create trigger audit_kyc_checks after insert on public.kyc_checks
  for each row execute function public.audit_capture('kyc_checked');
create trigger audit_consents after insert on public.consents
  for each row execute function public.audit_capture('consent_granted');
create trigger audit_consents_status after update of status on public.consents
  for each row execute function public.audit_capture('consent_granted', 'consent');
create trigger audit_consent_links after insert on public.consent_links
  for each row execute function public.audit_capture('consent_carried_forward');
create trigger audit_fetches after insert on public.fetches
  for each row execute function public.audit_capture('data_fetched');
create trigger audit_policies after insert on public.policies
  for each row execute function public.audit_capture('policy_what_if_created');
create trigger audit_insight_sheets after insert on public.insight_sheets
  for each row execute function public.audit_capture('insights_computed');
create trigger audit_decisions after insert on public.decisions
  for each row execute function public.audit_capture('decision_recorded');

-- Recomputes every hash in chain order with the same expression. Returns 'ok'
-- or the first problem. Also checks the stored head, so deleted tail rows
-- are caught (D26).
create function public.verify_audit_chain(p_session uuid) returns text
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  r record;
  v_expected_pos bigint := 0;
  v_prev text := 'GENESIS';
  v_head_pos bigint;
  v_head_hash text;
begin
  select chain_head_pos, chain_head_hash into v_head_pos, v_head_hash
    from public.demo_sessions where id = p_session;
  if not found then
    return 'unknown session';
  end if;

  for r in
    select * from public.audit_events where demo_session_id = p_session order by chain_pos
  loop
    v_expected_pos := v_expected_pos + 1;
    if r.chain_pos <> v_expected_pos then
      return format('broken at chain_pos %s: expected position %s (gap)', r.chain_pos, v_expected_pos);
    end if;
    if r.hash_v <> 1 then
      return format('broken at chain_pos %s: unknown hash format %s', r.chain_pos, r.hash_v);
    end if;
    if r.prev_hash <> v_prev then
      return format('broken at chain_pos %s: prev_hash does not match the previous row', r.chain_pos);
    end if;
    if r.row_hash <> public.audit_row_hash(r.prev_hash, r.chain_pos, r.case_id, r.event_type, r.payload,
                                           r.actor_user_id, r.acting_role, r.created_at) then
      return format('broken at chain_pos %s: row_hash does not match its contents', r.chain_pos);
    end if;
    v_prev := r.row_hash;
  end loop;

  if v_expected_pos <> v_head_pos or v_prev <> v_head_hash then
    return format('head mismatch: chain ends at %s but the session head is %s', v_expected_pos, v_head_pos);
  end if;
  return 'ok';
end
$$;
