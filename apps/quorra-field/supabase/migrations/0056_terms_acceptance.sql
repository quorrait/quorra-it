-- Record that the account owner agreed to the Terms of Service and Privacy Policy.
-- signup-complete (service role) writes these. The browser is not granted insert or update.

alter table public.business
  add column if not exists terms_accepted_at timestamptz,
  add column if not exists terms_version text;

create or replace function public.guard_business_server_cols()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  -- Only direct client writes (PostgREST as anon/authenticated) are restricted. Edge functions use the service role.
  if current_user in ('authenticated', 'anon') then
    if tg_op = 'INSERT' then
      new.stripe_account_id := null;
      new.stripe_connected := false;
      new.terminal_location_id := null;
      new.qbo_connected := false;
      new.qbo_company := null;
      new.terms_accepted_at := null;
      new.terms_version := null;
    elsif new.stripe_account_id is distinct from old.stripe_account_id
       or new.stripe_connected is distinct from old.stripe_connected
       or new.terminal_location_id is distinct from old.terminal_location_id
       or new.qbo_connected is distinct from old.qbo_connected
       or new.qbo_company is distinct from old.qbo_company
       or new.calendar_token is distinct from old.calendar_token
       or new.terms_accepted_at is distinct from old.terms_accepted_at
       or new.terms_version is distinct from old.terms_version then
      raise exception 'This setting is managed by the server';
    end if;
  end if;
  return new;
end $$;

revoke execute on function public.guard_business_server_cols() from public, anon, authenticated;
