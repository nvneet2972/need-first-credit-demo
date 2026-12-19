-- Write functions, called by RPC with the service key (D16). Each one is a
-- single transaction: a failure part-way leaves no rows. Each starts with
-- _begin(), which records who is acting so the audit triggers can stamp it.

create function public._begin(p_actor text, p_role text) returns void
language plpgsql as $$
begin
  if coalesce(btrim(p_actor), '') = '' then
    raise exception 'ACCESS: an actor is required';
  end if;
  if p_role is null or p_role not in ('rm', 'credit_officer', 'compliance', 'seeder') then
    raise exception 'ACCESS: unknown role %', p_role;
  end if;
  -- The seeding routine acts as a fixed identity (CF4).
  if (p_role = 'seeder') <> (p_actor = 'system:seeder') then
    raise exception 'ACCESS: the seeding identity is system:seeder with role seeder';
  end if;
  perform set_config('app.actor_id', p_actor, true);
  perform set_config('app.acting_role', p_role, true);
end
$$;

create function public._session_open(p_session uuid) returns void
language plpgsql as $$
begin
  if not exists (select 1 from public.demo_sessions where id = p_session and archived_at is null) then
    raise exception 'ACCESS: demo session % is unknown or archived', p_session;
  end if;
end
$$;

create function public._insert_need_lines(p_case uuid, p_requirement_row uuid, p_lines jsonb) returns void
language plpgsql as $$
begin
  if jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) = 0 then
    raise exception 'INPUT: at least one need line is required';
  end if;
  insert into public.need_lines (case_id, requirement_row_id, line_no, purpose, named_product, named_product_id,
                                 amount, tenure_months, asset_price, own_contribution, collateral)
  select p_case, p_requirement_row, l.ord::integer,
         l.v ->> 'purpose',
         l.v ->> 'named_product',
         l.v ->> 'named_product_id',
         (l.v ->> 'amount')::bigint,
         (l.v ->> 'tenure_months')::integer,
         (l.v ->> 'asset_price')::bigint,
         (l.v ->> 'own_contribution')::bigint,
         case when jsonb_typeof(l.v -> 'collateral') = 'object' then l.v -> 'collateral' end
    from jsonb_array_elements(p_lines) with ordinality as l(v, ord);
end
$$;

-- ---------------------------------------------------------------------------

create function public.start_demo_session(p_actor text, p_role text, p_label text) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_id uuid;
begin
  perform public._begin(p_actor, p_role);
  insert into public.demo_sessions (label, created_by) values (p_label, p_actor) returning id into v_id;
  return v_id;
end
$$;

create function public.archive_demo_session(p_actor text, p_role text, p_session uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform public._begin(p_actor, p_role);
  update public.demo_sessions set archived_at = now() where id = p_session and archived_at is null;
  if not found then
    raise exception 'ACCESS: demo session % is unknown or already archived', p_session;
  end if;
end
$$;

create function public.open_case(
  p_actor text, p_role text, p_session uuid, p_persona_template text, p_customer_type text,
  p_date_of_birth date, p_declared_monthly_income bigint, p_declared_annual_turnover bigint
) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_id uuid;
begin
  perform public._begin(p_actor, p_role);
  perform public._session_open(p_session);
  insert into public.cases (demo_session_id, persona_template, customer_type, date_of_birth,
                            declared_monthly_income, declared_annual_turnover)
  values (p_session, p_persona_template, p_customer_type, p_date_of_birth,
          p_declared_monthly_income, p_declared_annual_turnover)
  returning id into v_id;
  return v_id;
end
$$;

-- Step 1: the customer's words and the proposed need lines, as a draft.
create function public.draft_requirement(
  p_actor text, p_role text, p_case uuid, p_verbatim text, p_channel text,
  p_ai_model text, p_ai_prompt_version text, p_need_lines jsonb
) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_row uuid;
  v_session uuid;
begin
  perform public._begin(p_actor, p_role);
  select demo_session_id into v_session from public.cases where id = p_case;
  if not found then
    raise exception 'INPUT: unknown case %', p_case;
  end if;
  perform public._session_open(v_session);
  insert into public.requirements (case_id, requirement_id, version, captured_by, channel, ai_model,
                                   ai_prompt_version, verbatim_sha256)
  values (p_case, gen_random_uuid(), 1, p_actor, coalesce(p_channel, 'branch'), p_ai_model, p_ai_prompt_version,
          encode(sha256(convert_to(p_verbatim, 'UTF8')), 'hex'))
  returning id into v_row;
  insert into public.requirement_texts (requirement_row_id, verbatim) values (v_row, p_verbatim);
  perform public._insert_need_lines(p_case, v_row, p_need_lines);
  return v_row;
end
$$;

-- Editing a locked requirement: a new draft version with a reason; the old
-- version is superseded. Its consents carry forward at lock where unchanged.
create function public.revise_requirement(
  p_actor text, p_role text, p_requirement_row uuid, p_change_reason text, p_verbatim text, p_need_lines jsonb
) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_old public.requirements;
  v_text text;
  v_row uuid;
begin
  perform public._begin(p_actor, p_role);
  select * into v_old from public.requirements where id = p_requirement_row for update;
  if not found or v_old.status <> 'locked' then
    raise exception 'ORDER_VIOLATION: only the current locked version of a requirement can be revised';
  end if;
  v_text := coalesce(p_verbatim, (select verbatim from public.requirement_texts where requirement_row_id = v_old.id));
  if v_text is null then
    raise exception 'INPUT: the customer''s words were erased; give them again to revise';
  end if;

  update public.requirements set status = 'superseded' where id = v_old.id;
  insert into public.requirements (case_id, requirement_id, version, supersedes_version, change_reason,
                                   captured_by, channel, ai_model, ai_prompt_version, verbatim_sha256)
  values (v_old.case_id, v_old.requirement_id, v_old.version + 1, v_old.version, p_change_reason,
          p_actor, v_old.channel, v_old.ai_model, v_old.ai_prompt_version,
          encode(sha256(convert_to(v_text, 'UTF8')), 'hex'))
  returning id into v_row;
  insert into public.requirement_texts (requirement_row_id, verbatim) values (v_row, v_text);
  perform public._insert_need_lines(v_old.case_id, v_row, p_need_lines);
  return v_row;
end
$$;

-- Lock: fix candidate products and required sources per need line (the app
-- derives them with engine.deriveCandidates), then carry forward consents for
-- need lines whose purpose, amount, collateral and sources are unchanged.
create function public.lock_requirement(p_actor text, p_role text, p_requirement_row uuid, p_derivations jsonb)
returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_req public.requirements;
  v_prev_row uuid;
  v_line public.need_lines;
  v_old public.need_lines;
  v_d jsonb;
  v_carried integer := 0;
  v_consent uuid;
begin
  perform public._begin(p_actor, p_role);
  select * into v_req from public.requirements where id = p_requirement_row for update;
  if not found or v_req.status <> 'draft' then
    raise exception 'ORDER_VIOLATION: only a draft requirement can be locked';
  end if;

  for v_line in select * from public.need_lines where requirement_row_id = v_req.id order by line_no loop
    select d into v_d from jsonb_array_elements(p_derivations) d where (d ->> 'line_no')::integer = v_line.line_no;
    if v_d is null then
      raise exception 'INPUT: no candidates or sources given for need line %', v_line.line_no;
    end if;
    if not ('bureau' = any (array(select jsonb_array_elements_text(v_d -> 'required_sources')))) then
      raise exception 'INPUT: every borrowing need pulls the credit bureau';
    end if;
    update public.need_lines
       set candidate_products = array(select jsonb_array_elements_text(v_d -> 'candidate_products')),
           required_sources = array(select jsonb_array_elements_text(v_d -> 'required_sources'))
     where id = v_line.id;
  end loop;

  update public.requirements set status = 'locked', locked_at = clock_timestamp() where id = v_req.id;

  if v_req.supersedes_version is not null then
    select id into v_prev_row from public.requirements
     where requirement_id = v_req.requirement_id and version = v_req.supersedes_version;
    for v_line in select * from public.need_lines where requirement_row_id = v_req.id loop
      select * into v_old from public.need_lines where requirement_row_id = v_prev_row and line_no = v_line.line_no;
      continue when not found;
      continue when v_old.purpose <> v_line.purpose
                 or v_old.amount <> v_line.amount
                 or v_old.asset_price is distinct from v_line.asset_price
                 or v_old.collateral is distinct from v_line.collateral
                 or (select array_agg(s order by s) from unnest(v_old.required_sources) s)
                    is distinct from (select array_agg(s order by s) from unnest(v_line.required_sources) s);
      for v_consent in
        select c.id from public.consents c
         where c.status = 'active' and c.expires_at > clock_timestamp()
           and (c.need_line_id = v_old.id
                or exists (select 1 from public.consent_links l where l.consent_id = c.id and l.need_line_id = v_old.id))
      loop
        insert into public.consent_links (case_id, consent_id, requirement_row_id, need_line_id,
                                          from_requirement_row_id, from_need_line_id)
        values (v_req.case_id, v_consent, v_req.id, v_line.id, v_prev_row, v_old.id);
        v_carried := v_carried + 1;
      end loop;
    end loop;
  end if;

  return jsonb_build_object('requirement_row_id', v_req.id, 'version', v_req.version, 'consents_carried_forward', v_carried);
end
$$;

create function public.record_kyc(p_actor text, p_role text, p_case uuid, p_method text, p_passed boolean, p_details jsonb)
returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_id uuid;
begin
  perform public._begin(p_actor, p_role);
  insert into public.kyc_checks (case_id, method, passed, details)
  values (p_case, p_method, p_passed, coalesce(p_details, '{}'))
  returning id into v_id;
  return v_id;
end
$$;

-- Step 3: one consent per source. The OTP is simulated and verified by the
-- app before this call; the consent records when.
create function public.grant_consent(
  p_actor text, p_role text, p_need_line uuid, p_source text, p_notice jsonb, p_valid_days integer
) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_line public.need_lines;
  v_id uuid;
begin
  perform public._begin(p_actor, p_role);
  select * into v_line from public.need_lines where id = p_need_line;
  if not found then
    raise exception 'INPUT: unknown need line %', p_need_line;
  end if;
  if p_valid_days is null or p_valid_days not between 1 and 365 then
    raise exception 'INPUT: consent validity must be 1 to 365 days';
  end if;
  insert into public.consents (case_id, requirement_row_id, need_line_id, source, notice, otp_verified_at, expires_at)
  values (v_line.case_id, v_line.requirement_row_id, v_line.id, p_source, p_notice, clock_timestamp(),
          clock_timestamp() + make_interval(days => p_valid_days))
  returning id into v_id;
  return v_id;
end
$$;

create function public.withdraw_consent(p_actor text, p_role text, p_consent uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform public._begin(p_actor, p_role);
  update public.consents set status = 'withdrawn', withdrawn_at = clock_timestamp()
   where id = p_consent and status = 'active';
  if not found then
    raise exception 'INPUT: consent % is not active', p_consent;
  end if;
end
$$;

-- Step 4: store one source's data. An out-of-order attempt is refused by the
-- fetches trigger; the refusal itself is audited as order_violation_refused
-- (that separate insert succeeds) and returned to the app to show.
create function public.record_fetch(
  p_actor text, p_role text, p_need_line uuid, p_source text, p_consent uuid, p_payload jsonb
) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_line public.need_lines;
  v_session uuid;
  v_id uuid;
begin
  perform public._begin(p_actor, p_role);
  select * into v_line from public.need_lines where id = p_need_line;
  if not found then
    raise exception 'INPUT: unknown need line %', p_need_line;
  end if;
  begin
    insert into public.fetches (case_id, requirement_row_id, need_line_id, consent_id, source, payload)
    values (v_line.case_id, v_line.requirement_row_id, v_line.id, p_consent, p_source, p_payload)
    returning id into v_id;
    return jsonb_build_object('ok', true, 'fetch_id', v_id);
  exception when raise_exception then
    if sqlerrm not like 'ORDER_VIOLATION:%' then
      raise;
    end if;
    select demo_session_id into v_session from public.cases where id = v_line.case_id;
    perform public._audit(v_session, v_line.case_id, 'order_violation_refused',
      jsonb_build_object('need_line_id', v_line.id, 'source', p_source, 'consent_id', p_consent, 'message', sqlerrm));
    return jsonb_build_object('ok', false, 'error', sqlerrm);
  end;
end
$$;

-- The baseline policy is registered once by the seeding routine and checked
-- by content hash at every seeding and app start (D26).
create function public.register_baseline_policy(
  p_actor text, p_role text, p_version text, p_label text, p_document jsonb, p_content_hash text
) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_existing public.policies;
  v_id uuid;
begin
  perform public._begin(p_actor, p_role);
  if p_role <> 'seeder' then
    raise exception 'ACCESS: only the seeding routine registers a baseline policy';
  end if;
  -- Seeding and app start may register at the same moment: insert-or-skip,
  -- then compare against whichever row won.
  insert into public.policies (version, kind, label, document, content_hash, created_by)
  values (p_version, 'baseline', p_label, p_document, p_content_hash, p_actor)
  on conflict (version) do nothing
  returning id into v_id;
  if v_id is not null then
    return v_id;
  end if;
  select * into v_existing from public.policies where version = p_version;
  if v_existing.kind <> 'baseline' or v_existing.content_hash <> p_content_hash then
    raise exception 'POLICY: % is already registered with different content', p_version;
  end if;
  return v_existing.id;
end
$$;

-- A case-scoped what-if: a copy of a baseline that differs in threshold
-- values only (D26). It never becomes the baseline.
create function public.create_what_if_policy(
  p_actor text, p_role text, p_case uuid, p_based_on text, p_document jsonb, p_content_hash text
) returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_base public.policies;
  v_version text;
  v_meta text[] := array['version', 'kind', 'based_on_version', 'label', 'thresholds'];
  v_k text;
begin
  perform public._begin(p_actor, p_role);
  select * into v_base from public.policies where version = p_based_on and kind = 'baseline';
  if not found then
    raise exception 'POLICY: % is not a baseline policy', p_based_on;
  end if;
  -- Lock the case so two what-ifs on it at once cannot take the same number.
  perform 1 from public.cases where id = p_case for update;
  if not found then
    raise exception 'INPUT: unknown case %', p_case;
  end if;
  if (p_document - v_meta) <> (v_base.document - v_meta) then
    raise exception 'POLICY: a what-if may change threshold values only, not products, sources or business rules';
  end if;
  if (select array_agg(k order by k) from jsonb_object_keys(p_document -> 'thresholds') k)
     <> (select array_agg(k order by k) from jsonb_object_keys(v_base.document -> 'thresholds') k) then
    raise exception 'POLICY: a what-if must keep the same set of thresholds';
  end if;
  for v_k in select jsonb_object_keys(v_base.document -> 'thresholds') loop
    if ((p_document -> 'thresholds' -> v_k) - array['value', 'version'])
       <> ((v_base.document -> 'thresholds' -> v_k) - array['value', 'version']) then
      raise exception 'POLICY: a what-if may change a threshold''s value only (%)', v_k;
    end if;
  end loop;

  v_version := p_based_on || '-wi-' || left(p_case::text, 8) || '-' ||
               ((select count(*) from public.policies where case_id = p_case) + 1);
  insert into public.policies (version, kind, based_on_version, case_id, label, document, content_hash, created_by)
  values (v_version, 'what_if', p_based_on, p_case, 'What-if on ' || p_based_on,
          jsonb_set(jsonb_set(jsonb_set(p_document, '{version}', to_jsonb(v_version)),
                              '{kind}', '"what_if"'), '{based_on_version}', to_jsonb(p_based_on)),
          p_content_hash, p_actor);
  return v_version;
end
$$;

-- Steps 5–6: store the insight sheet and the decision the engine produced,
-- together. Consent IDs are derived from the fetches, never taken from the
-- caller, so the stored chain cannot name a consent that was not used.
create function public.record_evaluation(
  p_actor text, p_role text, p_need_line uuid, p_policy_version text, p_engine_version text,
  p_as_of timestamptz, p_insight_sheet jsonb, p_fetch_ids uuid[], p_decision jsonb, p_rerun_of uuid
) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_line public.need_lines;
  v_policy public.policies;
  v_sheet uuid;
  v_decision uuid;
  v_consents uuid[];
begin
  perform public._begin(p_actor, p_role);
  select * into v_line from public.need_lines where id = p_need_line;
  if not found then
    raise exception 'INPUT: unknown need line %', p_need_line;
  end if;
  select * into v_policy from public.policies where version = p_policy_version;
  if not found then
    raise exception 'POLICY: unknown policy %', p_policy_version;
  end if;
  if v_policy.kind = 'what_if' and v_policy.case_id <> v_line.case_id then
    raise exception 'POLICY: what-if % belongs to another case', p_policy_version;
  end if;
  if (p_decision ->> 'need_line_id') is distinct from p_need_line::text then
    raise exception 'INPUT: the decision is for another need line';
  end if;
  if (p_decision ->> 'policy_version') is distinct from p_policy_version then
    raise exception 'INPUT: the decision was made under another policy version';
  end if;
  if exists (select unnest(coalesce(p_fetch_ids, '{}'))
             except select id from public.fetches where need_line_id = p_need_line) then
    raise exception 'INPUT: every fetch must belong to this need line';
  end if;
  if p_rerun_of is not null and not exists (
       select 1 from public.decisions where id = p_rerun_of and need_line_id = p_need_line) then
    raise exception 'INPUT: a re-run must point at an earlier decision on the same need line';
  end if;

  select coalesce(array_agg(distinct consent_id) filter (where consent_id is not null), '{}')
    into v_consents from public.fetches where id = any (p_fetch_ids);

  insert into public.insight_sheets (case_id, requirement_row_id, need_line_id, policy_version, fetch_ids,
                                     sheet, engine_version, as_of)
  values (v_line.case_id, v_line.requirement_row_id, v_line.id, p_policy_version, coalesce(p_fetch_ids, '{}'),
          p_insight_sheet, p_engine_version, p_as_of)
  returning id into v_sheet;

  insert into public.decisions (case_id, requirement_row_id, need_line_id, insight_sheet_id, policy_version,
                                policy_kind, engine_version, as_of, consent_ids, fetch_ids, products, decision,
                                outcome, offered_product, offered_amount, rerun_of_decision_id)
  values (v_line.case_id, v_line.requirement_row_id, v_line.id, v_sheet, p_policy_version, v_policy.kind,
          p_engine_version, p_as_of, v_consents, coalesce(p_fetch_ids, '{}'), coalesce(p_decision -> 'products', '[]'),
          p_decision, p_decision ->> 'outcome', p_decision -> 'offered' ->> 'product_id',
          (p_decision -> 'offered' ->> 'amount')::bigint, p_rerun_of)
  returning id into v_decision;

  if v_policy.kind = 'baseline' then
    update public.cases set status = 'decided' where id = v_line.case_id and status = 'open';
  end if;
  return jsonb_build_object('insight_sheet_id', v_sheet, 'decision_id', v_decision);
end
$$;

-- Erase the customer's verbatim words (DPDP request). The hash stays.
create function public.erase_verbatim_text(p_actor text, p_role text, p_requirement_row uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform public._begin(p_actor, p_role);
  delete from public.requirement_texts where requirement_row_id = p_requirement_row;
  if not found then
    raise exception 'INPUT: no stored text for requirement %', p_requirement_row;
  end if;
end
$$;
