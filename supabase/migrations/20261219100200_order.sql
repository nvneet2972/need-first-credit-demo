-- The SOP's order, enforced by the database (§10 controls). Refusals use
-- SQLSTATE P0001 with a message starting 'ORDER_VIOLATION:', which the app
-- shows verbatim. Append-only tables refuse UPDATE and DELETE outright.

create function public.forbid_change() returns trigger
language plpgsql as $$
begin
  raise exception 'IMMUTABLE: % rows are append-only (% refused)', tg_table_name, tg_op;
end
$$;

create trigger need_lines_no_delete before delete on public.need_lines
  for each row execute function public.forbid_change();
create trigger kyc_checks_immutable before update or delete on public.kyc_checks
  for each row execute function public.forbid_change();
create trigger consents_no_delete before delete on public.consents
  for each row execute function public.forbid_change();
create trigger consent_links_immutable before update or delete on public.consent_links
  for each row execute function public.forbid_change();
create trigger fetches_immutable before update or delete on public.fetches
  for each row execute function public.forbid_change();
create trigger policies_immutable before update or delete on public.policies
  for each row execute function public.forbid_change();
create trigger insight_sheets_immutable before update or delete on public.insight_sheets
  for each row execute function public.forbid_change();
create trigger decisions_immutable before update or delete on public.decisions
  for each row execute function public.forbid_change();
create trigger requirement_texts_no_update before update on public.requirement_texts
  for each row execute function public.forbid_change();
create trigger cases_no_delete before delete on public.cases
  for each row execute function public.forbid_change();

-- Requirements: draft → locked → superseded, and nothing else changes.
create function public.requirements_guard() returns trigger
language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'IMMUTABLE: requirement versions are never deleted';
  end if;
  if (to_jsonb(new) - array['status', 'locked_at']) <> (to_jsonb(old) - array['status', 'locked_at']) then
    raise exception 'IMMUTABLE: a requirement version cannot be edited; create a new version with a change reason';
  end if;
  if new.status = old.status then
    return new;
  end if;
  if not ((old.status = 'draft' and new.status = 'locked' and new.locked_at is not null)
       or (old.status = 'locked' and new.status = 'superseded' and new.locked_at = old.locked_at)) then
    raise exception 'ORDER_VIOLATION: a requirement cannot move from % to %', old.status, new.status;
  end if;
  return new;
end
$$;

create trigger requirements_guard before update or delete on public.requirements
  for each row execute function public.requirements_guard();

-- Need lines are written only while their requirement version is a draft.
create function public.need_lines_guard() returns trigger
language plpgsql as $$
declare
  v_status text;
  v_case uuid;
begin
  select status, case_id into v_status, v_case from public.requirements where id = new.requirement_row_id;
  if v_status is distinct from 'draft' then
    raise exception 'ORDER_VIOLATION: need lines are fixed once the requirement is locked (status %)', v_status;
  end if;
  if new.case_id <> v_case then
    raise exception 'ORDER_VIOLATION: need line and requirement belong to different cases';
  end if;
  if tg_op = 'UPDATE' and (new.id <> old.id or new.requirement_row_id <> old.requirement_row_id) then
    raise exception 'IMMUTABLE: a need line cannot move to another requirement';
  end if;
  return new;
end
$$;

create trigger need_lines_guard before insert or update on public.need_lines
  for each row execute function public.need_lines_guard();

-- Consents only after lock, only for a source the locked need line requires.
create function public.consents_guard() returns trigger
language plpgsql as $$
declare
  v_line public.need_lines;
  v_status text;
begin
  if tg_op = 'UPDATE' then
    if (to_jsonb(new) - array['status', 'withdrawn_at']) <> (to_jsonb(old) - array['status', 'withdrawn_at'])
       or old.status <> 'active' or new.status not in ('withdrawn', 'expired') then
      raise exception 'IMMUTABLE: a consent can only move from active to withdrawn or expired';
    end if;
    return new;
  end if;

  select * into v_line from public.need_lines where id = new.need_line_id;
  select status into v_status from public.requirements where id = new.requirement_row_id;
  if v_status is distinct from 'locked' then
    raise exception 'ORDER_VIOLATION: consent asked before the need was locked (requirement is %)', coalesce(v_status, 'missing');
  end if;
  if v_line.requirement_row_id <> new.requirement_row_id or v_line.case_id <> new.case_id then
    raise exception 'ORDER_VIOLATION: consent does not match its need line';
  end if;
  if not (new.source = any (v_line.required_sources)) then
    raise exception 'ORDER_VIOLATION: % is not a source the locked need requires', new.source;
  end if;
  return new;
end
$$;

create trigger consents_guard before insert or update on public.consents
  for each row execute function public.consents_guard();

-- Fetches: the requirement version is the current locked one, the source is
-- required, and (except for the bank's own records) an active, unexpired,
-- OTP-verified consent for that source is bound to this need line, directly
-- or through a carry-forward link.
create function public.fetches_guard() returns trigger
language plpgsql as $$
declare
  v_line public.need_lines;
  v_status text;
  v_consent public.consents;
begin
  select * into v_line from public.need_lines where id = new.need_line_id;
  if not found then
    raise exception 'ORDER_VIOLATION: unknown need line';
  end if;
  select status into v_status from public.requirements where id = v_line.requirement_row_id;
  if v_status is distinct from 'locked' then
    raise exception 'ORDER_VIOLATION: data cannot be fetched before the need is locked (requirement is %)', v_status;
  end if;
  if new.requirement_row_id <> v_line.requirement_row_id or new.case_id <> v_line.case_id then
    raise exception 'ORDER_VIOLATION: fetch does not match its need line';
  end if;
  if not (new.source = any (v_line.required_sources)) then
    raise exception 'ORDER_VIOLATION: % is not a source the locked need requires', new.source;
  end if;

  if new.source = 'bank_internal' then
    -- The bank's own record: no consent needed (D18), but still a traced fetch.
    if new.consent_id is not null then
      raise exception 'ORDER_VIOLATION: bank records are read without a consent';
    end if;
    return new;
  end if;

  if new.consent_id is null then
    raise exception 'ORDER_VIOLATION: no consent given for %', new.source;
  end if;
  select * into v_consent from public.consents where id = new.consent_id;
  if not found or v_consent.source <> new.source then
    raise exception 'ORDER_VIOLATION: the consent does not cover %', new.source;
  end if;
  if v_consent.status <> 'active' then
    raise exception 'ORDER_VIOLATION: the consent for % is %', new.source, v_consent.status;
  end if;
  if v_consent.expires_at <= clock_timestamp() then
    raise exception 'ORDER_VIOLATION: the consent for % has expired', new.source;
  end if;
  if v_consent.need_line_id <> new.need_line_id
     and not exists (select 1 from public.consent_links l
                      where l.consent_id = v_consent.id and l.need_line_id = new.need_line_id) then
    raise exception 'ORDER_VIOLATION: the consent for % was given for another need; an old consent is never stretched', new.source;
  end if;
  return new;
end
$$;

create trigger fetches_guard before insert on public.fetches
  for each row execute function public.fetches_guard();

-- Insight sheets and decisions only for a locked need line.
create function public.evaluation_guard() returns trigger
language plpgsql as $$
declare
  v_line public.need_lines;
  v_status text;
begin
  select * into v_line from public.need_lines where id = new.need_line_id;
  select status into v_status from public.requirements where id = v_line.requirement_row_id;
  if v_status is distinct from 'locked' then
    raise exception 'ORDER_VIOLATION: a need can only be evaluated once locked (requirement is %)', coalesce(v_status, 'missing');
  end if;
  if new.requirement_row_id <> v_line.requirement_row_id or new.case_id <> v_line.case_id then
    raise exception 'ORDER_VIOLATION: evaluation does not match its need line';
  end if;
  return new;
end
$$;

create trigger insight_sheets_guard before insert on public.insight_sheets
  for each row execute function public.evaluation_guard();
create trigger decisions_guard before insert on public.decisions
  for each row execute function public.evaluation_guard();
