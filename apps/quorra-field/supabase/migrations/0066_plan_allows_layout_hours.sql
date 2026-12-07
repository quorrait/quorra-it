-- Essentials includes custom invoice layout (custom_layout). Enterprise keeps it.
-- custom_layout is one key for the invoice and estimate layout and the website lead form.
-- Open hours and booking rules (booking_rules) are on every plan: Basic, Essentials,
-- Enterprise, and a trial or custom account. plan_id_of maps a trial to the plan that
-- was picked, and maps a custom or unknown plan to Basic, so the else branch covers those.
-- QuickBooks (qbo) and reports stay Enterprise-only.
-- Not applied from this repo. Run it in Supabase after merge.
-- The rest of plan_allows matches 0039_plan_gating.sql.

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
$$;

revoke all on function public.plan_allows(uuid, text) from public, anon, authenticated;
grant execute on function public.plan_allows(uuid, text) to service_role;

-- Basic is denied custom_layout. The sentence has to name Essentials, which is now the cheapest plan that includes it.
create or replace function public.guard_plan_columns() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  -- booking_rules is true on every plan, so this branch does not run. The sentence is unchanged from 0039.
  if new.hours is distinct from old.hours and not public.plan_allows(new.owner_id, 'booking_rules') then
    raise exception 'Upgrade to Enterprise to change open hours and booking rules';
  end if;
  if new.reminders is distinct from old.reminders and not public.plan_allows(new.owner_id, 'reminders') then
    raise exception 'Upgrade to Essentials to change visit reminders';
  end if;
  if new.pay_period is distinct from old.pay_period and not public.plan_allows(new.owner_id, 'timesheets') then
    raise exception 'Upgrade to Essentials to change the pay period';
  end if;
  if new.vendors is distinct from old.vendors and not public.plan_allows(new.owner_id, 'purchase_orders') then
    raise exception 'Upgrade to Essentials to change vendors';
  end if;
  if (new.doc_settings is distinct from old.doc_settings or new.lead_form is distinct from old.lead_form)
     and not public.plan_allows(new.owner_id, 'custom_layout') then
    raise exception 'Upgrade to Essentials to change the invoice layout or lead form';
  end if;
  if (new.qbo_connected is distinct from old.qbo_connected or new.qbo_company is distinct from old.qbo_company
      or new.qbo_deposit_account is distinct from old.qbo_deposit_account or new.qbo_deposit_name is distinct from old.qbo_deposit_name)
     and not public.plan_allows(new.owner_id, 'qbo') then
    raise exception 'Upgrade to Enterprise to use QuickBooks';
  end if;
  return new;
end $$;
