-- Step 7 (SOP §9): explain, offer and record.
--  * overrides: an RM override needs a reason code and a note. Choosing
--    another product that passed every gate takes effect at once; offering a
--    product the engine referred raises risk and waits for a credit officer.
--    A hard stop (gate 1) or a product never considered can't be overridden.
--  * product_consents: one answer per product, "No" unless the customer says
--    Yes with an OTP; at most one Yes per need line. The Key Fact Statement
--    shown is stored with its hash, so the consent binds to what was shown.
--  * thirty_day_checks: a Yes schedules one, due 30 days later on the demo
--    clock (D5). Compliance runs it, independent of the RM.
--  * close_case: closes the audit record once every need line is settled.
-- Step 7 acts on baseline decisions only (D26): every function here refuses a
-- what-if decision, and a baseline that a newer one has replaced.

create function public.catalog_override_reasons() returns text[]
language sql immutable as $$
  select array['customer_preference','existing_relationship','additional_security_offered',
               'income_not_captured','other']::text[]
$$;

create table public.overrides (
  id uuid primary key default gen_random_uuid(),
  case_id uuid not null references public.cases (id),
  need_line_id uuid not null references public.need_lines (id),
  decision_id uuid not null references public.decisions (id),
  kind text not null check (kind in ('choose_product', 'raise_risk')),
  product_id text not null check (product_id = any (public.catalog_products())),
  amount bigint not null check (amount > 0),
  reason_code text not null check (reason_code = any (public.catalog_override_reasons())),
  note text not null check (char_length(btrim(note)) between 10 and 500),
  status text not null check (status in ('effective', 'pending', 'approved', 'rejected')),
  requested_by text not null,
  resolved_by text,
  resolved_at timestamptz,
  resolution_note text check (resolution_note is null or char_length(btrim(resolution_note)) between 3 and 500),
  created_at timestamptz not null default clock_timestamp(),
  -- Risk-neutral overrides take effect at once; risk-raising ones wait (SOP §9).
  check ((kind = 'choose_product') = (status = 'effective')),
  check ((status in ('approved', 'rejected')) = (resolved_at is not null and resolved_by is not null))
);
-- One override at a time waits for a credit officer.
create unique index overrides_one_pending on public.overrides (need_line_id) where status = 'pending';
create index overrides_decision_id_idx on public.overrides (decision_id);
create index overrides_case_id_idx on public.overrides (case_id);

create table public.product_consents (
  id uuid primary key default gen_random_uuid(),
  case_id uuid not null references public.cases (id),
  need_line_id uuid not null references public.need_lines (id),
  decision_id uuid not null references public.decisions (id),
  override_id uuid references public.overrides (id),
  product_id text not null check (product_id = any (public.catalog_products())),
  amount bigint not null check (amount > 0),
  answer text not null check (answer in ('yes', 'no')),
  otp_verified_at timestamptz,
  key_facts jsonb not null,
  key_facts_sha256 text not null,
  created_at timestamptz not null default clock_timestamp(),
  check ((answer = 'yes') = (otp_verified_at is not null)),
  unique (decision_id, product_id)
);
-- A customer takes at most one product for one need.
create unique index product_consents_one_yes on public.product_consents (need_line_id) where answer = 'yes';
create index product_consents_case_id_idx on public.product_consents (case_id);

create table public.thirty_day_checks (
  id uuid primary key default gen_random_uuid(),
  case_id uuid not null references public.cases (id),
  product_consent_id uuid not null unique references public.product_consents (id),
  -- On the demo clock: real time plus the session's clock offset (D5).
  due_at timestamptz not null,
  done_at timestamptz,
  done_on_demo_clock timestamptz,
  understood boolean,
  matches_need boolean,
  note text check (note is null or char_length(note) <= 500),
  created_at timestamptz not null default clock_timestamp(),
  check ((done_at is null) = (understood is null)),
  check ((done_at is null) = (matches_need is null)),
  check ((done_at is null) = (done_on_demo_clock is null))
);
create index thirty_day_checks_case_id_idx on public.thirty_day_checks (case_id);

alter table public.overrides enable row level security;
alter table public.product_consents enable row level security;
alter table public.thirty_day_checks enable row level security;

-- ---------------------------------------------------------------------------
-- Immutability. Product consents never change. An override changes once,
-- pending to approved or rejected. A 30-day check changes once, when run.
-- A closed case stays closed, and gets no new baseline decision.
-- ---------------------------------------------------------------------------
create trigger product_consents_immutable before update or delete on public.product_consents
  for each row execute function public.forbid_change();

create function public.overrides_guard() returns trigger
language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'IMMUTABLE: overrides are never deleted';
  end if;
  if old.status <> 'pending' or new.status not in ('approved', 'rejected')
     or (to_jsonb(new) - array['status', 'resolved_by', 'resolved_at', 'resolution_note'])
        <> (to_jsonb(old) - array['status', 'resolved_by', 'resolved_at', 'resolution_note']) then
    raise exception 'IMMUTABLE: an override changes only once, from pending to approved or rejected';
  end if;
  return new;
end
$$;
create trigger overrides_guard before update or delete on public.overrides
  for each row execute function public.overrides_guard();

create function public.thirty_day_checks_guard() returns trigger
language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'IMMUTABLE: 30-day checks are never deleted';
  end if;
  if old.done_at is not null
     or (to_jsonb(new) - array['done_at', 'done_on_demo_clock', 'understood', 'matches_need', 'note'])
        <> (to_jsonb(old) - array['done_at', 'done_on_demo_clock', 'understood', 'matches_need', 'note']) then
    raise exception 'IMMUTABLE: a 30-day check is recorded once';
  end if;
  return new;
end
$$;
create trigger thirty_day_checks_guard before update or delete on public.thirty_day_checks
  for each row execute function public.thirty_day_checks_guard();

create function public.cases_closed_guard() returns trigger
language plpgsql as $$
begin
  if old.status = 'closed' and new.status <> 'closed' then
    raise exception 'ORDER_VIOLATION: a closed case stays closed; its audit record is final';
  end if;
  return new;
end
$$;
create trigger cases_closed_guard before update of status on public.cases
  for each row execute function public.cases_closed_guard();

create function public.decisions_case_open() returns trigger
language plpgsql as $$
begin
  if new.policy_kind = 'baseline'
     and exists (select 1 from public.cases where id = new.case_id and status = 'closed') then
    raise exception 'ORDER_VIOLATION: the case is closed; it gets no new decision';
  end if;
  return new;
end
$$;
create trigger decisions_case_open before insert on public.decisions
  for each row execute function public.decisions_case_open();

-- ---------------------------------------------------------------------------
-- Audit (D19): AFTER triggers, one event per change, in the same transaction.
-- Free text (override notes) goes on the chain as a hash only.
-- ---------------------------------------------------------------------------
create function public.audit_offer_capture() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_session uuid;
  v_type text;
  v_payload jsonb;
  sha text;
begin
  select demo_session_id into v_session from public.cases where id = new.case_id;

  if tg_table_name = 'overrides' then
    if tg_op = 'INSERT' then
      v_type := case when new.status = 'effective' then 'override_applied' else 'override_requested' end;
      v_payload := jsonb_build_object(
        'override_id', new.id, 'need_line_id', new.need_line_id, 'decision_id', new.decision_id,
        'kind', new.kind, 'product_id', new.product_id, 'amount', new.amount,
        'reason_code', new.reason_code, 'status', new.status,
        'note_sha256', encode(sha256(convert_to(new.note, 'UTF8')), 'hex'));
    else
      v_type := 'override_' || new.status;
      v_payload := jsonb_build_object(
        'override_id', new.id, 'status', new.status, 'requested_by', new.requested_by,
        'resolution_note_sha256', encode(sha256(convert_to(coalesce(new.resolution_note, ''), 'UTF8')), 'hex'));
    end if;
  elsif tg_table_name = 'product_consents' then
    v_type := 'product_consent_' || new.answer;
    v_payload := jsonb_build_object(
      'product_consent_id', new.id, 'need_line_id', new.need_line_id, 'decision_id', new.decision_id,
      'override_id', new.override_id, 'product_id', new.product_id, 'amount', new.amount,
      'answer', new.answer, 'otp_verified_at', new.otp_verified_at, 'key_facts_sha256', new.key_facts_sha256);
  else -- thirty_day_checks
    if tg_op = 'INSERT' then
      v_type := 'thirty_day_check_scheduled';
      v_payload := jsonb_build_object('check_id', new.id, 'product_consent_id', new.product_consent_id, 'due_at', new.due_at);
    else
      v_type := 'thirty_day_check_done';
      v_payload := jsonb_build_object(
        'check_id', new.id, 'understood', new.understood, 'matches_need', new.matches_need,
        'done_on_demo_clock', new.done_on_demo_clock,
        'note_sha256', case when new.note is null then null
                            else encode(sha256(convert_to(new.note, 'UTF8')), 'hex') end);
    end if;
  end if;

  perform public._audit(v_session, new.case_id, v_type, jsonb_strip_nulls(v_payload));
  return null;
end
$$;

create trigger audit_overrides after insert or update on public.overrides
  for each row execute function public.audit_offer_capture();
create trigger audit_product_consents after insert on public.product_consents
  for each row execute function public.audit_offer_capture();
create trigger audit_thirty_day_checks after insert or update on public.thirty_day_checks
  for each row execute function public.audit_offer_capture();

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------

-- "Now" on a session's demo clock (D5).
create function public._demo_now(p_session uuid) returns timestamptz
language sql stable as $$
  select clock_timestamp() + make_interval(days => s.clock_offset_days)
    from public.demo_sessions s where s.id = p_session
$$;

-- The decision Step 7 may act on: the newest baseline decision on its need
-- line, for the locked requirement, on an open case in a live session.
create function public._step7_decision(p_decision uuid) returns public.decisions
language plpgsql as $$
declare
  v_d public.decisions;
  v_req_status text;
  v_case public.cases;
begin
  select * into v_d from public.decisions where id = p_decision;
  if not found then
    raise exception 'INPUT: unknown decision %', p_decision;
  end if;
  if v_d.policy_kind <> 'baseline' then
    raise exception 'INPUT: Step 7 acts on the baseline decision only; a what-if is never offered (D26)';
  end if;
  if exists (select 1 from public.decisions n
              where n.need_line_id = v_d.need_line_id and n.policy_kind = 'baseline'
                and (n.created_at, n.id) > (v_d.created_at, v_d.id)) then
    raise exception 'INPUT: a newer decision replaced this one; reload the case';
  end if;
  select status into v_req_status from public.requirements where id = v_d.requirement_row_id;
  if v_req_status is distinct from 'locked' then
    raise exception 'ORDER_VIOLATION: the need behind this decision is %, not locked', coalesce(v_req_status, 'missing');
  end if;
  select * into v_case from public.cases where id = v_d.case_id;
  if v_case.status = 'closed' then
    raise exception 'ORDER_VIOLATION: the case is closed; its audit record is final';
  end if;
  perform public._session_open(v_case.demo_session_id);
  return v_d;
end
$$;

-- One product's stored evaluation from a decision (never recomputed).
create function public._product_eval(p_decision public.decisions, p_product text) returns jsonb
language sql immutable as $$
  select e from jsonb_array_elements(p_decision.products) e where e ->> 'product_id' = p_product limit 1
$$;

-- What the customer is offered on this decision: the newest override that is
-- in force, else the engine's offer. {product_id, amount, override_id} or null.
create function public._effective_offer(p_decision public.decisions) returns jsonb
language sql stable as $$
  select coalesce(
    (select jsonb_build_object('product_id', o.product_id, 'amount', o.amount, 'override_id', o.id)
       from public.overrides o
      where o.decision_id = p_decision.id and o.status in ('effective', 'approved')
      order by o.created_at desc, o.id desc limit 1),
    case when p_decision.offered_product is not null then
      jsonb_build_object('product_id', p_decision.offered_product, 'amount', p_decision.offered_amount,
                         'override_id', null) end)
$$;

-- ---------------------------------------------------------------------------
-- Write functions (D16)
-- ---------------------------------------------------------------------------

create function public.request_override(
  p_actor text, p_role text, p_decision uuid, p_kind text, p_product text, p_reason text, p_note text
) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_d public.decisions;
  v_p jsonb;
  v_eff jsonb;
  v_status text;
  v_id uuid;
begin
  perform public._begin(p_actor, p_role);
  if p_role not in ('rm', 'seeder') then
    raise exception 'ACCESS: only the RM asks for an override (SOP §9)';
  end if;
  v_d := public._step7_decision(p_decision);
  if exists (select 1 from public.product_consents where need_line_id = v_d.need_line_id and answer = 'yes') then
    raise exception 'ORDER_VIOLATION: the customer already said yes to a product; the offer is fixed';
  end if;
  if exists (select 1 from public.overrides where need_line_id = v_d.need_line_id and status = 'pending') then
    raise exception 'INPUT: an override is already waiting for a credit officer';
  end if;
  if p_reason is null or not (p_reason = any (public.catalog_override_reasons())) then
    raise exception 'INPUT: an override needs a reason code';
  end if;
  if char_length(btrim(coalesce(p_note, ''))) < 10 then
    raise exception 'INPUT: an override needs a note of at least 10 characters';
  end if;

  v_p := public._product_eval(v_d, p_product);
  if v_p is null then
    raise exception 'INPUT: % was not considered for this need; an override cannot add a product', p_product;
  end if;
  v_eff := public._effective_offer(v_d);
  if v_eff ->> 'product_id' = p_product then
    raise exception 'INPUT: % is already the offer', p_product;
  end if;

  if p_kind = 'choose_product' then
    if v_p ->> 'status' <> 'eligible' then
      raise exception 'INPUT: % did not pass every gate (%); offering it raises risk, so ask for a credit officer''s approval',
        p_product, v_p ->> 'status';
    end if;
    v_status := 'effective';
  elsif p_kind = 'raise_risk' then
    if exists (select 1 from jsonb_array_elements(v_p -> 'gates') g
                where (g ->> 'gate')::int = 1 and g ->> 'status' <> 'pass') then
      raise exception 'INPUT: % stopped at gate 1 (a hard stop); a hard stop cannot be overridden', p_product;
    end if;
    if v_p ->> 'status' <> 'refer' then
      raise exception 'INPUT: only a product the engine referred can be raised for approval; % is %',
        p_product, v_p ->> 'status';
    end if;
    v_status := 'pending';
  else
    raise exception 'INPUT: unknown override kind %', p_kind;
  end if;
  if (v_p ->> 'amount') is null then
    raise exception 'INPUT: % has no amount the engine could size', p_product;
  end if;

  insert into public.overrides (case_id, need_line_id, decision_id, kind, product_id, amount, reason_code, note,
                                status, requested_by)
  values (v_d.case_id, v_d.need_line_id, v_d.id, p_kind, p_product, (v_p ->> 'amount')::bigint, p_reason,
          btrim(p_note), v_status, p_actor)
  returning id into v_id;
  return jsonb_build_object('override_id', v_id, 'status', v_status);
end
$$;

-- A credit officer approves or rejects an override that raises risk. The
-- person who asked can't approve it.
create function public.resolve_override(
  p_actor text, p_role text, p_override uuid, p_approve boolean, p_note text
) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_o public.overrides;
begin
  perform public._begin(p_actor, p_role);
  if p_role <> 'credit_officer' then
    raise exception 'ACCESS: only a credit officer approves an override that raises risk (SOP §9)';
  end if;
  select * into v_o from public.overrides where id = p_override;
  if not found then
    raise exception 'INPUT: unknown override %', p_override;
  end if;
  if v_o.status <> 'pending' then
    raise exception 'INPUT: this override is % already', v_o.status;
  end if;
  if v_o.requested_by = p_actor then
    raise exception 'ACCESS: the person who asked for an override cannot approve it';
  end if;
  if p_approve is null then
    raise exception 'INPUT: approve or reject';
  end if;
  if char_length(btrim(coalesce(p_note, ''))) < 3 then
    raise exception 'INPUT: say why, in a short note';
  end if;
  perform public._step7_decision(v_o.decision_id);
  update public.overrides
     set status = case when p_approve then 'approved' else 'rejected' end,
         resolved_by = p_actor, resolved_at = clock_timestamp(), resolution_note = btrim(p_note)
   where id = p_override;
end
$$;

-- The customer's answer for one product. "No" is the default and needs no
-- OTP; "Yes" needs one (simulated, checked by the app before this call).
create function public.record_product_consent(
  p_actor text, p_role text, p_decision uuid, p_product text, p_answer text, p_otp_verified boolean,
  p_key_facts jsonb
) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_d public.decisions;
  v_p jsonb;
  v_eff jsonb;
  v_amount bigint;
  v_override uuid;
  v_id uuid;
  v_check uuid;
  v_session uuid;
begin
  perform public._begin(p_actor, p_role);
  if p_role not in ('rm', 'seeder') then
    raise exception 'ACCESS: the RM records the customer''s answer';
  end if;
  v_d := public._step7_decision(p_decision);
  if p_answer is null or p_answer not in ('yes', 'no') then
    raise exception 'INPUT: the answer is yes or no';
  end if;
  if exists (select 1 from public.overrides where need_line_id = v_d.need_line_id and status = 'pending') then
    raise exception 'INPUT: an override is waiting for a credit officer; settle it first';
  end if;

  v_p := public._product_eval(v_d, p_product);
  v_eff := public._effective_offer(v_d);
  if v_eff ->> 'product_id' = p_product then
    v_amount := (v_eff ->> 'amount')::bigint;
    v_override := (v_eff ->> 'override_id')::uuid;
  elsif v_p is not null and v_p ->> 'status' = 'eligible' and (v_p ->> 'amount') is not null then
    v_amount := (v_p ->> 'amount')::bigint;
  else
    raise exception 'INPUT: % is not an offer on this need line', p_product;
  end if;

  if jsonb_typeof(p_key_facts) <> 'object'
     or p_key_facts ->> 'decision_id' is distinct from p_decision::text
     or p_key_facts ->> 'product_id' is distinct from p_product
     or (p_key_facts ->> 'amount')::bigint is distinct from v_amount then
    raise exception 'INPUT: the Key Fact Statement shown does not match this offer; reload the page';
  end if;

  if p_answer = 'yes' then
    if p_otp_verified is not true then
      raise exception 'INPUT: a Yes is confirmed by the customer''s OTP';
    end if;
    if exists (select 1 from public.product_consents where need_line_id = v_d.need_line_id and answer = 'yes') then
      raise exception 'INPUT: the customer already said yes to a product for this need';
    end if;
  end if;
  if exists (select 1 from public.product_consents where decision_id = v_d.id and product_id = p_product) then
    raise exception 'INPUT: the customer already answered for %', p_product;
  end if;

  insert into public.product_consents (case_id, need_line_id, decision_id, override_id, product_id, amount, answer,
                                       otp_verified_at, key_facts, key_facts_sha256)
  values (v_d.case_id, v_d.need_line_id, v_d.id, v_override, p_product, v_amount, p_answer,
          case when p_answer = 'yes' then clock_timestamp() end, p_key_facts,
          encode(sha256(convert_to(p_key_facts::text, 'UTF8')), 'hex'))
  returning id into v_id;

  if p_answer = 'yes' then
    select demo_session_id into v_session from public.cases where id = v_d.case_id;
    insert into public.thirty_day_checks (case_id, product_consent_id, due_at)
    values (v_d.case_id, v_id, public._demo_now(v_session) + interval '30 days')
    returning id into v_check;
  end if;
  return jsonb_build_object('product_consent_id', v_id, 'thirty_day_check_id', v_check);
end
$$;

-- Close the audit record: every need line of the locked requirement has a
-- decision, no override is waiting, and every offer has the customer's answer.
create function public.close_case(p_actor text, p_role text, p_case uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_case public.cases;
  v_req uuid;
  v_line public.need_lines;
  v_d public.decisions;
  v_eff jsonb;
begin
  perform public._begin(p_actor, p_role);
  if p_role not in ('rm', 'seeder') then
    raise exception 'ACCESS: the RM closes the case';
  end if;
  select * into v_case from public.cases where id = p_case;
  if not found then
    raise exception 'INPUT: unknown case %', p_case;
  end if;
  perform public._session_open(v_case.demo_session_id);
  if v_case.status = 'closed' then
    raise exception 'INPUT: the case is already closed';
  end if;
  select id into v_req from public.requirements where case_id = p_case and status = 'locked';
  if v_req is null then
    raise exception 'ORDER_VIOLATION: the case has no locked need';
  end if;

  for v_line in select * from public.need_lines where requirement_row_id = v_req order by line_no loop
    select * into v_d from public.decisions
     where need_line_id = v_line.id and policy_kind = 'baseline'
     order by created_at desc, id desc limit 1;
    if not found then
      raise exception 'INPUT: need line % has no decision yet', v_line.line_no;
    end if;
    if exists (select 1 from public.overrides where need_line_id = v_line.id and status = 'pending') then
      raise exception 'INPUT: need line % has an override waiting for a credit officer', v_line.line_no;
    end if;
    v_eff := public._effective_offer(v_d);
    if v_eff is not null then
      if not exists (select 1 from public.product_consents
                      where decision_id = v_d.id and (product_id = v_eff ->> 'product_id' or answer = 'yes')) then
        raise exception 'INPUT: need line %: record the customer''s answer to the offer first', v_line.line_no;
      end if;
    elsif v_d.outcome <> 'decline' then
      raise exception 'INPUT: need line % is %; a credit officer or fresh data must settle it before the case closes',
        v_line.line_no, replace(v_d.outcome, '_', ' ');
    end if;
  end loop;

  update public.cases set status = 'closed' where id = p_case;
end
$$;

-- The 30-day check (SOP §9): an independent call asks whether the customer
-- understood what they bought. Compliance runs it, not the RM. The database
-- records whether the product taken still serves the locked need.
create function public.record_thirty_day_check(
  p_actor text, p_role text, p_check uuid, p_understood boolean, p_note text
) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_c public.thirty_day_checks;
  v_pc public.product_consents;
  v_session uuid;
  v_now timestamptz;
  v_matches boolean;
begin
  perform public._begin(p_actor, p_role);
  if p_role not in ('compliance', 'seeder') then
    raise exception 'ACCESS: the 30-day check is independent of the RM; compliance runs it';
  end if;
  select * into v_c from public.thirty_day_checks where id = p_check;
  if not found then
    raise exception 'INPUT: unknown 30-day check %', p_check;
  end if;
  if v_c.done_at is not null then
    raise exception 'INPUT: this 30-day check was recorded already';
  end if;
  if p_understood is null then
    raise exception 'INPUT: record whether the customer understood what they bought';
  end if;
  select demo_session_id into v_session from public.cases where id = v_c.case_id;
  perform public._session_open(v_session);
  v_now := public._demo_now(v_session);
  if v_now < v_c.due_at then
    raise exception 'ORDER_VIOLATION: the 30-day check is not due until % (demo clock); advance the clock to run it',
      to_char(v_c.due_at at time zone 'Asia/Kolkata', 'DD Mon YYYY');
  end if;

  select * into v_pc from public.product_consents where id = v_c.product_consent_id;
  select exists (
    select 1 from public.need_lines nl join public.requirements r on r.id = nl.requirement_row_id
     where nl.id = v_pc.need_line_id and r.status = 'locked' and v_pc.product_id = any (nl.candidate_products)
  ) into v_matches;

  update public.thirty_day_checks
     set done_at = clock_timestamp(), done_on_demo_clock = v_now, understood = p_understood,
         matches_need = v_matches, note = nullif(btrim(coalesce(p_note, '')), '')
   where id = p_check;
  return jsonb_build_object('matches_need', v_matches);
end
$$;

-- Move a demo run's clock forward, so the 30-day check can be shown live (D5).
create function public.advance_demo_clock(p_actor text, p_role text, p_session uuid, p_days integer) returns integer
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_offset integer;
begin
  perform public._begin(p_actor, p_role);
  perform public._session_open(p_session);
  if p_days is null or p_days not between 1 and 60 then
    raise exception 'INPUT: advance the clock by 1 to 60 days';
  end if;
  update public.demo_sessions set clock_offset_days = clock_offset_days + p_days
   where id = p_session and clock_offset_days + p_days <= 400
  returning clock_offset_days into v_offset;
  if v_offset is null then
    raise exception 'INPUT: the demo clock goes at most 400 days ahead';
  end if;
  return v_offset;
end
$$;

-- ---------------------------------------------------------------------------
-- Access (CF1, D16): the service role reads the new tables and calls only the
-- write functions; the API roles get nothing.
-- ---------------------------------------------------------------------------
revoke all on public.overrides, public.product_consents, public.thirty_day_checks from anon, authenticated;
revoke insert, update, delete, truncate, references, trigger
  on public.overrides, public.product_consents, public.thirty_day_checks from service_role;
grant select on public.overrides, public.product_consents, public.thirty_day_checks to service_role;

revoke all on function
  public.catalog_override_reasons(),
  public.overrides_guard(),
  public.thirty_day_checks_guard(),
  public.cases_closed_guard(),
  public.decisions_case_open(),
  public.audit_offer_capture(),
  public._demo_now(uuid),
  public._step7_decision(uuid),
  public._product_eval(public.decisions, text),
  public._effective_offer(public.decisions),
  public.request_override(text, text, uuid, text, text, text, text),
  public.resolve_override(text, text, uuid, boolean, text),
  public.record_product_consent(text, text, uuid, text, text, boolean, jsonb),
  public.close_case(text, text, uuid),
  public.record_thirty_day_check(text, text, uuid, boolean, text),
  public.advance_demo_clock(text, text, uuid, integer)
from public, anon, authenticated, service_role;

grant execute on function
  public.catalog_override_reasons(),
  public.request_override(text, text, uuid, text, text, text, text),
  public.resolve_override(text, text, uuid, boolean, text),
  public.record_product_consent(text, text, uuid, text, text, boolean, jsonb),
  public.close_case(text, text, uuid),
  public.record_thirty_day_check(text, text, uuid, boolean, text),
  public.advance_demo_clock(text, text, uuid, integer)
to service_role;
