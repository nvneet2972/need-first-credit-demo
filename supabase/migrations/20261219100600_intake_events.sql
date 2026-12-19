-- Step 1 intake events that change no business row (D10, D20): the AI
-- proposed need lines, or the intake fell back to the guided form. They go on
-- the case's audit chain like every other event. The payload is built here
-- from a fixed list of keys, so the customer's words can never reach the
-- audit log through this function.

create function public.record_intake_event(
  p_actor text, p_role text, p_case uuid, p_event text, p_details jsonb
) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_case public.cases;
begin
  perform public._begin(p_actor, p_role);
  if p_event is null or p_event not in ('ai_intake_proposed', 'ai_intake_fallback') then
    raise exception 'INPUT: unknown intake event %', p_event;
  end if;
  select * into v_case from public.cases where id = p_case;
  if not found then
    raise exception 'INPUT: unknown case %', p_case;
  end if;
  perform public._session_open(v_case.demo_session_id);
  perform public._audit(v_case.demo_session_id, v_case.id, p_event, jsonb_strip_nulls(jsonb_build_object(
    'reason', left(p_details ->> 'reason', 40),
    'model', left(p_details ->> 'model', 80),
    'prompt_version', left(p_details ->> 'prompt_version', 40),
    'latency_ms', case when jsonb_typeof(p_details -> 'latency_ms') = 'number' then (p_details ->> 'latency_ms')::numeric::bigint end,
    'line_count', case when jsonb_typeof(p_details -> 'line_count') = 'number' then (p_details ->> 'line_count')::numeric::integer end
  )));
end
$$;

revoke all on function public.record_intake_event(text, text, uuid, text, jsonb) from public, anon, authenticated;
grant execute on function public.record_intake_event(text, text, uuid, text, jsonb) to service_role;
