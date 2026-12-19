-- Access hardening (CF1, D16, D22). Runs last so it covers every object above.
--  * anon and authenticated: nothing on any table, view, sequence or function.
--  * service_role (server only): SELECT on tables; writes only through the
--    SECURITY DEFINER functions below; EXECUTE on those functions only.
--  * Supabase grants EXECUTE on new functions to PUBLIC, anon and
--    authenticated by default; that is revoked here and for future objects.

revoke all on all tables in schema public from anon, authenticated;
revoke all on all sequences in schema public from anon, authenticated;
revoke all on all functions in schema public from public, anon, authenticated;

revoke insert, update, delete, truncate, references, trigger on all tables in schema public from service_role;
grant select on all tables in schema public to service_role;
revoke all on all functions in schema public from service_role;

grant execute on function
  public.start_demo_session(text, text, text),
  public.archive_demo_session(text, text, uuid),
  public.open_case(text, text, uuid, text, text, date, bigint, bigint),
  public.draft_requirement(text, text, uuid, text, text, text, text, jsonb),
  public.revise_requirement(text, text, uuid, text, text, jsonb),
  public.lock_requirement(text, text, uuid, jsonb),
  public.record_kyc(text, text, uuid, text, boolean, jsonb),
  public.grant_consent(text, text, uuid, text, jsonb, integer),
  public.withdraw_consent(text, text, uuid),
  public.record_fetch(text, text, uuid, text, uuid, jsonb),
  public.register_baseline_policy(text, text, text, text, jsonb, text),
  public.create_what_if_policy(text, text, uuid, text, jsonb, text),
  public.record_evaluation(text, text, uuid, text, text, timestamptz, jsonb, uuid[], jsonb, uuid),
  public.erase_verbatim_text(text, text, uuid),
  public.verify_audit_chain(uuid),
  public.catalog_sources(),
  public.catalog_consented_sources(),
  public.catalog_products(),
  public.catalog_purposes(),
  public.catalog_customer_types(),
  public.catalog_collateral_types()
to service_role;

-- Future objects created by this role get no default grants to the API roles.
alter default privileges in schema public revoke all on tables from anon, authenticated;
alter default privileges in schema public revoke all on sequences from anon, authenticated;
alter default privileges in schema public revoke execute on functions from public, anon, authenticated;
