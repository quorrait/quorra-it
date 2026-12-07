-- Per-business feature overrides. The plan and its seat count stay as they are.
-- plan_allows is true when the plan includes the feature, or when that feature
-- is listed on the business. Authenticated and anon clients cannot set the list.
-- Not applied from this repo. Run it in Supabase after merge.
-- plan_allows starts from 0066_plan_allows_layout_hours.sql.
-- guard_business_server_cols starts from 0056_terms_acceptance.sql.
-- guard_plan_columns (0066) and guard_commission (0039) already call plan_allows,
-- so an override unlocks those writes without replacing them.

alter table public.business
  add column if not exists feature_overrides text[] not null default '{}';

comment on column public.business.feature_overrides is
  'Extra feature keys this business may use. The plan and seat count are unchanged. Server-managed.';

create or replace function public.plan_allows(p_owner uuid, p_feature text) returns boolean
language sql stable security definer set search_path = public as $$
  select case public.plan_id_of(p_owner)
    when 'enterprise' then p_feature in (
      'booking', 'reminders', 'reschedule_texts', 'timesheets', 'purchase_orders', 'service_plans',
      'qbo', 'custom_layout', 'reports', 'booking_rules')
    when 'essentials' then p_feature in (
      'booking', 'reminders', 'reschedule_texts', 'timesheets', 'purchase_orders', 'service_plans',
      'custom_layout', 'booking_rules')
    else p_feature in ('booking_rules')
  end
  or exists (
    select 1 from public.business b
    where b.owner_id = p_owner
      and p_feature = any (coalesce(b.feature_overrides, '{}'))
  )
$$;

revoke all on function public.plan_allows(uuid, text) from public, anon, authenticated;
grant execute on function public.plan_allows(uuid, text) to service_role;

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
      new.feature_overrides := '{}'::text[];
    elsif new.stripe_account_id is distinct from old.stripe_account_id
       or new.stripe_connected is distinct from old.stripe_connected
       or new.terminal_location_id is distinct from old.terminal_location_id
       or new.qbo_connected is distinct from old.qbo_connected
       or new.qbo_company is distinct from old.qbo_company
       or new.calendar_token is distinct from old.calendar_token
       or new.terms_accepted_at is distinct from old.terms_accepted_at
       or new.terms_version is distinct from old.terms_version
       or new.feature_overrides is distinct from old.feature_overrides then
      raise exception 'This setting is managed by the server';
    end if;
  end if;
  return new;
end $$;

revoke execute on function public.guard_business_server_cols() from public, anon, authenticated;

notify pgrst, 'reload schema';
