-- One active allow-list row per email (security review). If an Auth account
-- is deleted and the person re-invited, the new account id replaces the old
-- row instead of leaving two active rows, so removing them by email always
-- removes the one that works.

create or replace function public.allow_demo_user(p_user_id uuid, p_email text, p_label text) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_email text := lower(btrim(coalesce(p_email, '')));
begin
  if p_user_id is null or v_email = '' then
    raise exception 'INPUT: a user id and email are required';
  end if;
  update public.demo_users set removed_at = clock_timestamp()
   where email = v_email and user_id <> p_user_id and removed_at is null;
  insert into public.demo_users (user_id, email, label)
  values (p_user_id, v_email, nullif(btrim(coalesce(p_label, '')), ''))
  on conflict (user_id) do update
    set email = excluded.email, label = excluded.label, removed_at = null;
end
$$;

create unique index demo_users_one_active_per_email on public.demo_users (email) where removed_at is null;

revoke all on function public.allow_demo_user(uuid, text, text) from public, anon, authenticated, service_role;
grant execute on function public.allow_demo_user(uuid, text, text) to service_role;
