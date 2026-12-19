-- No source is contacted before the need is locked and consented (SOP §5–6).
-- The fetches trigger refuses an out-of-order insert, but by then the app
-- would already have called the source. So the checks move into one
-- function, used both by the trigger and by authorise_fetch(), which the
-- app calls before it contacts the (mock) source.

-- Returns null if the fetch is allowed, otherwise the refusal message.
create function public._fetch_refusal(p_need_line uuid, p_source text, p_consent uuid) returns text
language plpgsql stable as $$
declare
  v_line public.need_lines;
  v_status text;
  v_consent public.consents;
begin
  select * into v_line from public.need_lines where id = p_need_line;
  if not found then
    return 'ORDER_VIOLATION: unknown need line';
  end if;
  select status into v_status from public.requirements where id = v_line.requirement_row_id;
  if v_status is distinct from 'locked' then
    return format('ORDER_VIOLATION: data cannot be fetched before the need is locked (requirement is %s)', v_status);
  end if;
  if not (p_source = any (v_line.required_sources)) then
    return format('ORDER_VIOLATION: %s is not a source the locked need requires', p_source);
  end if;

  if p_source = 'bank_internal' then
    -- The bank's own record: no consent needed (D18), but still a traced fetch.
    if p_consent is not null then
      return 'ORDER_VIOLATION: bank records are read without a consent';
    end if;
    return null;
  end if;

  if p_consent is null then
    return format('ORDER_VIOLATION: no consent given for %s', p_source);
  end if;
  select * into v_consent from public.consents where id = p_consent;
  if not found or v_consent.source <> p_source then
    return format('ORDER_VIOLATION: the consent does not cover %s', p_source);
  end if;
  if v_consent.status <> 'active' then
    return format('ORDER_VIOLATION: the consent for %s is %s', p_source, v_consent.status);
  end if;
  if v_consent.expires_at <= clock_timestamp() then
    return format('ORDER_VIOLATION: the consent for %s has expired', p_source);
  end if;
  if v_consent.need_line_id <> p_need_line
     and not exists (select 1 from public.consent_links l
                      where l.consent_id = v_consent.id and l.need_line_id = p_need_line) then
    return format('ORDER_VIOLATION: the consent for %s was given for another need; an old consent is never stretched', p_source);
  end if;
  return null;
end
$$;

create or replace function public.fetches_guard() returns trigger
language plpgsql as $$
declare
  v_line public.need_lines;
  v_refusal text;
begin
  v_refusal := public._fetch_refusal(new.need_line_id, new.source, new.consent_id);
  if v_refusal is not null then
    raise exception '%', v_refusal;
  end if;
  select * into v_line from public.need_lines where id = new.need_line_id;
  if new.requirement_row_id <> v_line.requirement_row_id or new.case_id <> v_line.case_id then
    raise exception 'ORDER_VIOLATION: fetch does not match its need line';
  end if;
  return new;
end
$$;

-- Called by the app before it contacts a source. A refusal is audited as
-- order_violation_refused, exactly as a refused insert is.
create function public.authorise_fetch(p_actor text, p_role text, p_need_line uuid, p_source text, p_consent uuid)
returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_line public.need_lines;
  v_case public.cases;
  v_started timestamptz;
  v_refusal text;
begin
  perform public._begin(p_actor, p_role);
  select * into v_line from public.need_lines where id = p_need_line;
  if not found then
    raise exception 'INPUT: unknown need line %', p_need_line;
  end if;
  select * into v_case from public.cases where id = v_line.case_id;
  v_refusal := public._fetch_refusal(p_need_line, p_source, p_consent);
  if v_refusal is not null then
    perform public._audit(v_case.demo_session_id, v_case.id, 'order_violation_refused',
      jsonb_build_object('need_line_id', p_need_line, 'source', p_source, 'consent_id', p_consent,
                         'message', v_refusal, 'stage', 'before_source_call'));
    return jsonb_build_object('ok', false, 'error', v_refusal);
  end if;
  select started_at into v_started from public.demo_sessions where id = v_case.demo_session_id;
  return jsonb_build_object('ok', true, 'persona_template', v_case.persona_template, 'session_started_at', v_started);
end
$$;

revoke all on function public._fetch_refusal(uuid, text, uuid) from public, anon, authenticated, service_role;
revoke all on function public.fetches_guard() from public, anon, authenticated, service_role;
revoke all on function public.authorise_fetch(text, text, uuid, text, uuid) from public, anon, authenticated;
grant execute on function public.authorise_fetch(text, text, uuid, text, uuid) to service_role;
