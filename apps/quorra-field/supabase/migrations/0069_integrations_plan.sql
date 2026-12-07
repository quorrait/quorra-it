-- Integrations (Quo texting and other apps) are Enterprise-only.
-- Stripe card payments and phone calendar sync are not in this list; they stay on every plan.
-- QuickBooks stays its own Enterprise key, qbo.
-- A business.feature_overrides entry can grant integrations without changing the plan or seats.
-- Not applied from this repo. Run it in Supabase after merge.
-- plan_allows starts from 0068_feature_overrides.sql, with integrations added to Enterprise only.
-- business_quo has no grants for anon or authenticated, so there is no client-writable Quo column to guard.

create or replace function public.plan_allows(p_owner uuid, p_feature text) returns boolean
language sql stable security definer set search_path = public as $$
  select case public.plan_id_of(p_owner)
    when 'enterprise' then p_feature in (
      'booking', 'reminders', 'reschedule_texts', 'timesheets', 'purchase_orders', 'service_plans',
      'qbo', 'custom_layout', 'reports', 'booking_rules', 'integrations')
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
