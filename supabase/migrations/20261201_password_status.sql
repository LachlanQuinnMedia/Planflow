-- Does the person asking still have a password from before the 24 November 2026 security change?
--
-- Those passwords were stored in a way that could be read with the public key, so each has to be
-- replaced. The accounts are the ones still marked case-insensitive, or not yet moved across.
-- Changing or resetting the password clears the mark (the auth function already does that).
--
-- The answer is only ever about the caller: yes or no. Nothing else in user_secrets can be read.

create or replace function public.password_status() returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((
    select s.password_ci is true or s.legacy_password_sha256 is not null
      from public.user_secrets s
     where s.user_id = (select auth.uid())
  ), false)
$$;

revoke all on function public.password_status() from public, anon;
grant execute on function public.password_status() to authenticated;
