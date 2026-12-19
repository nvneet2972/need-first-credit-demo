-- Invite-only demo login (D22). Supabase Auth holds the accounts, with
-- sign-ups switched off; this table is the allow-list the app checks on
-- every request. Signing in is not enough: the account's id must be listed
-- here and not removed. Accounts are added by `npm run invite`, which
-- creates the Auth user and calls allow_demo_user.

create table public.demo_users (
  user_id uuid primary key,
  email text not null check (char_length(email) between 3 and 320),
  label text check (label is null or char_length(btrim(label)) between 1 and 80),
  added_at timestamptz not null default clock_timestamp(),
  removed_at timestamptz
);

alter table public.demo_users enable row level security;

-- Add (or re-admit) an account to the allow-list.
create function public.allow_demo_user(p_user_id uuid, p_email text, p_label text) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if p_user_id is null or coalesce(btrim(p_email), '') = '' then
    raise exception 'INPUT: a user id and email are required';
  end if;
  insert into public.demo_users (user_id, email, label)
  values (p_user_id, lower(btrim(p_email)), nullif(btrim(coalesce(p_label, '')), ''))
  on conflict (user_id) do update
    set email = excluded.email, label = excluded.label, removed_at = null;
end
$$;

-- Take an account off the allow-list; its next request is refused.
create function public.remove_demo_user(p_user_id uuid) returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  update public.demo_users set removed_at = clock_timestamp()
   where user_id = p_user_id and removed_at is null;
  return found;
end
$$;

revoke all on public.demo_users from anon, authenticated;
revoke insert, update, delete, truncate, references, trigger on public.demo_users from service_role;
grant select on public.demo_users to service_role;

revoke all on function public.allow_demo_user(uuid, text, text), public.remove_demo_user(uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.allow_demo_user(uuid, text, text), public.remove_demo_user(uuid) to service_role;
