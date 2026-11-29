-- Screen access belongs in the database, not only in the app.
-- src/lib/access.ts hides invoices, estimates, customers, and the other
-- role-gated screens. The policies below were still "any member of the account".
-- Owner always has every feature. Manager, Office, Sales, and Technician follow
-- the same defaults, and a list on business.role_access or team_members.access
-- replaces that default the same way the app does. Billing stays owner-only.
--
-- Technicians keep jobs and the calendar (the app still shows them only the
-- jobs assigned to them) and can still schedule a job, including the lead the
-- job form files. Customers stay available when that feature is on (it is, for
-- a technician, unless the business turns it off). Deletes of invoices,
-- estimates, and customers stay limited to owners and managers.
--
-- invite_info() and accept_invite() are security definer, so the public invite
-- page and accepting an invite do not read the invites table through RLS.
-- Not applied from this repo. Run it in Supabase after merge.

create or replace function public.can_feature(p_feature text) returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  role text;
  personal jsonb;
  custom jsonb;
  defaults text[];
begin
  if auth.uid() is null or p_feature is null or btrim(p_feature) = '' then
    return false;
  end if;

  -- A login with no team row is the business owner of their own account.
  if auth.uid() = public.account_id() and not exists (
    select 1 from public.account_members am where am.user_id = auth.uid()
  ) then
    return true;
  end if;

  select tm.role, tm.access into role, personal
  from public.account_members am
  join public.team_members tm on tm.id = am.team_member_id
  where am.user_id = auth.uid();

  if role = 'Owner' then
    return true;
  end if;
  -- Billing is never granted by a role list or a personal list.
  if p_feature = 'billing' then
    return false;
  end if;

  -- A list saved on this person wins over the role, including an empty list.
  if jsonb_typeof(personal) = 'array' then
    return jsonb_exists(personal, p_feature);
  end if;

  select b.role_access -> role into custom
  from public.business b
  where b.owner_id = public.account_id();

  if jsonb_typeof(custom) = 'array' then
    return jsonb_exists(custom, p_feature);
  end if;

  defaults := case role
    when 'Manager' then array['money','calendar','jobs','customers','leads','estimates','invoices','pricebook','templates','import','plans','purchase_orders','team','timesheets','reports','settings']
    when 'Office' then array['calendar','jobs','customers','leads','estimates','invoices','pricebook','templates','import','plans','purchase_orders']
    when 'Sales' then array['calendar','jobs','customers','leads','estimates','pricebook','templates']
    when 'Technician' then array['calendar','jobs','customers']
    else array[]::text[]
  end;
  return p_feature = any (defaults);
end $$;

revoke all on function public.can_feature(text) from public, anon;
grant execute on function public.can_feature(text) to authenticated;

create or replace function public.can_any(p_features text[]) returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from unnest(coalesce(p_features, array[]::text[])) as f(feature)
    where public.can_feature(f.feature)
  );
$$;

revoke all on function public.can_any(text[]) from public, anon;
grant execute on function public.can_any(text[]) to authenticated;

-- Drop every permissive policy these tables still have, so an old "any member"
-- policy cannot keep the rows visible.
do $$
declare t text;
begin
  foreach t in array array['invoices', 'customers', 'estimates', 'jobs', 'price_items', 'leads', 'doc_templates', 'time_entries', 'purchase_orders', 'service_plans', 'payments'] loop
    execute format('drop policy if exists "account rows" on public.%I', t);
    execute format('drop policy if exists "own rows" on public.%I', t);
    execute format('drop policy if exists %I on public.%I', 'own ' || t, t);
    execute format('drop policy if exists %I on public.%I', 'read ' || t, t);
    execute format('drop policy if exists %I on public.%I', 'insert ' || t, t);
    execute format('drop policy if exists %I on public.%I', 'update ' || t, t);
    execute format('drop policy if exists %I on public.%I', 'delete ' || t, t);
    execute format('drop policy if exists "read plan rows" on public.%I', t);
    execute format('drop policy if exists "insert plan rows" on public.%I', t);
    execute format('drop policy if exists "update plan rows" on public.%I', t);
    execute format('drop policy if exists "delete plan rows" on public.%I', t);
  end loop;
end $$;

drop policy if exists "read account payments" on public.payments;
drop policy if exists "read own payments" on public.payments;

-- Invoices. Import may file history. Money and reports do not open the rows
-- themselves: those screens use payments, and invoice amounts stay with the
-- invoices feature. Delete stays owner/manager.
create policy "read invoices" on public.invoices for select
  using (
    owner_id = (select public.account_id())
    and (select public.billing_can_read())
    and (select public.can_any(array['invoices', 'import']))
  );
create policy "insert invoices" on public.invoices for insert
  with check (
    owner_id = (select public.account_id())
    and (select public.billing_ok())
    and (select public.can_any(array['invoices', 'import']))
  );
create policy "update invoices" on public.invoices for update
  using (
    owner_id = (select public.account_id())
    and (select public.billing_ok())
    and (select public.can_any(array['invoices', 'import']))
  )
  with check (
    owner_id = (select public.account_id())
    and (select public.billing_ok())
    and (select public.can_any(array['invoices', 'import']))
  );
create policy "delete invoices" on public.invoices for delete
  using (
    owner_id = (select public.account_id())
    and (select public.billing_ok())
    and (select public.is_manager())
    and (select public.can_feature('invoices'))
  );

-- Estimates. Same shape. The delete button in the app is still rejected for
-- anyone who is not an owner or manager, which is what the previous policy did.
create policy "read estimates" on public.estimates for select
  using (
    owner_id = (select public.account_id())
    and (select public.billing_can_read())
    and (select public.can_feature('estimates'))
  );
create policy "insert estimates" on public.estimates for insert
  with check (
    owner_id = (select public.account_id())
    and (select public.billing_ok())
    and (select public.can_feature('estimates'))
  );
create policy "update estimates" on public.estimates for update
  using (
    owner_id = (select public.account_id())
    and (select public.billing_ok())
    and (select public.can_feature('estimates'))
  )
  with check (
    owner_id = (select public.account_id())
    and (select public.billing_ok())
    and (select public.can_feature('estimates'))
  );
create policy "delete estimates" on public.estimates for delete
  using (
    owner_id = (select public.account_id())
    and (select public.billing_ok())
    and (select public.is_manager())
    and (select public.can_feature('estimates'))
  );

-- Customers. A technician has this feature unless the business turns it off.
-- Import creates customers while filing jobs and invoices.
create policy "read customers" on public.customers for select
  using (
    owner_id = (select public.account_id())
    and (select public.billing_can_read())
    and (select public.can_any(array['customers', 'import']))
  );
create policy "insert customers" on public.customers for insert
  with check (
    owner_id = (select public.account_id())
    and (select public.billing_ok())
    and (select public.can_any(array['customers', 'import']))
  );
create policy "update customers" on public.customers for update
  using (
    owner_id = (select public.account_id())
    and (select public.billing_ok())
    and (select public.can_feature('customers'))
  )
  with check (
    owner_id = (select public.account_id())
    and (select public.billing_ok())
    and (select public.can_feature('customers'))
  );
create policy "delete customers" on public.customers for delete
  using (
    owner_id = (select public.account_id())
    and (select public.billing_ok())
    and (select public.is_manager())
    and (select public.can_feature('customers'))
  );

-- Payments have no client write policy. record_payment() and the Stripe webhook write them.
create policy "read account payments" on public.payments for select
  using (
    owner_id = (select public.account_id())
    and (select public.billing_can_read())
    and (select public.can_any(array['invoices', 'money', 'reports', 'import']))
  );

create or replace function public.record_payment(p_invoice_id uuid, p_amount_cents int, p_method text)
returns public.payments
language plpgsql
security definer
set search_path = public
as $$
declare inv public.invoices; paid bigint; out public.payments;
begin
  if auth.uid() is null then raise exception 'Not signed in'; end if;
  if not public.billing_ok() then raise exception 'subscription required'; end if;
  if not public.can_any(array['invoices', 'import']) then
    raise exception 'You cannot record payments';
  end if;
  if p_method not in ('cash','check','other') then raise exception 'card payments are recorded automatically'; end if;
  select * into inv from public.invoices where id = p_invoice_id and owner_id = public.account_id();
  if not found then raise exception 'invoice not found'; end if;
  if inv.status in ('void','draft') then raise exception 'send the invoice before recording a payment'; end if;
  select coalesce(sum(amount_cents), 0) into paid from public.payments where invoice_id = inv.id;
  if p_amount_cents <= 0 or paid + p_amount_cents > public.invoice_total_cents(inv) then
    raise exception 'amount is more than the balance due';
  end if;
  insert into public.payments (owner_id, invoice_id, amount_cents, method)
  values (inv.owner_id, inv.id, p_amount_cents, p_method) returning * into out;
  return out;
end $$;

revoke all on function public.record_payment(uuid, int, text) from public, anon;
grant execute on function public.record_payment(uuid, int, text) to authenticated;

-- Jobs stay readable and editable for anyone with jobs, calendar, or import.
-- The app already limits a technician's list to jobs assigned to them. Doing
-- that again here would reject saving an unassigned job, because the save
-- asks for the new row back and that row would not be visible.
create policy "read jobs" on public.jobs for select
  using (
    owner_id = (select public.account_id())
    and (select public.billing_can_read())
    and (select public.can_any(array['jobs', 'calendar', 'import']))
  );
create policy "insert jobs" on public.jobs for insert
  with check (
    owner_id = (select public.account_id())
    and (select public.billing_ok())
    and (select public.can_any(array['jobs', 'calendar', 'import']))
  );
create policy "update jobs" on public.jobs for update
  using (
    owner_id = (select public.account_id())
    and (select public.billing_ok())
    and (select public.can_any(array['jobs', 'calendar', 'import']))
  )
  with check (
    owner_id = (select public.account_id())
    and (select public.billing_ok())
    and (select public.can_any(array['jobs', 'calendar', 'import']))
  );
create policy "delete jobs" on public.jobs for delete
  using (
    owner_id = (select public.account_id())
    and (select public.billing_ok())
    and (select public.can_any(array['settings', 'leads']))
  );

-- Leads. Scheduling a job also files a lead, so jobs and calendar may insert
-- one. Reading and changing the pipeline stays on the leads feature.
create policy "read leads" on public.leads for select
  using (
    owner_id = (select public.account_id())
    and (select public.billing_can_read())
    and (select public.can_any(array['leads', 'import']))
  );
create policy "insert leads" on public.leads for insert
  with check (
    owner_id = (select public.account_id())
    and (select public.billing_ok())
    and (select public.can_any(array['leads', 'jobs', 'calendar', 'import']))
  );
create policy "update leads" on public.leads for update
  using (
    owner_id = (select public.account_id())
    and (select public.billing_ok())
    and (select public.can_feature('leads'))
  )
  with check (
    owner_id = (select public.account_id())
    and (select public.billing_ok())
    and (select public.can_feature('leads'))
  );
create policy "delete leads" on public.leads for delete
  using (
    owner_id = (select public.account_id())
    and (select public.billing_ok())
    and (select public.can_feature('leads'))
  );

create policy "read price_items" on public.price_items for select
  using (
    owner_id = (select public.account_id())
    and (select public.billing_can_read())
    and (select public.can_any(array['pricebook', 'import']))
  );
create policy "insert price_items" on public.price_items for insert
  with check (
    owner_id = (select public.account_id())
    and (select public.billing_ok())
    and (select public.can_any(array['pricebook', 'import']))
  );
create policy "update price_items" on public.price_items for update
  using (
    owner_id = (select public.account_id())
    and (select public.billing_ok())
    and (select public.can_feature('pricebook'))
  )
  with check (
    owner_id = (select public.account_id())
    and (select public.billing_ok())
    and (select public.can_feature('pricebook'))
  );
create policy "delete price_items" on public.price_items for delete
  using (
    owner_id = (select public.account_id())
    and (select public.billing_ok())
    and (select public.can_feature('pricebook'))
  );

create policy "read doc_templates" on public.doc_templates for select
  using (
    owner_id = (select public.account_id())
    and (select public.billing_can_read())
    and (select public.can_feature('templates'))
  );
create policy "insert doc_templates" on public.doc_templates for insert
  with check (
    owner_id = (select public.account_id())
    and (select public.billing_ok())
    and (select public.can_feature('templates'))
  );
create policy "update doc_templates" on public.doc_templates for update
  using (
    owner_id = (select public.account_id())
    and (select public.billing_ok())
    and (select public.can_feature('templates'))
  )
  with check (
    owner_id = (select public.account_id())
    and (select public.billing_ok())
    and (select public.can_feature('templates'))
  );
create policy "delete doc_templates" on public.doc_templates for delete
  using (
    owner_id = (select public.account_id())
    and (select public.billing_ok())
    and (select public.can_feature('templates'))
  );

-- Plan-gated tables keep plan_allows_me on writes. The role feature is added
-- on top, so a plan that includes timesheets still does not open them to a
-- technician unless that role is allowed to see them.
create policy "read plan rows" on public.time_entries for select
  using (
    owner_id = (select public.account_id())
    and (select public.billing_can_read())
    and (select public.can_feature('timesheets'))
  );
create policy "insert plan rows" on public.time_entries for insert
  with check (
    owner_id = (select public.account_id())
    and (select public.billing_ok())
    and (select public.plan_allows_me('timesheets'))
    and (select public.can_feature('timesheets'))
  );
create policy "update plan rows" on public.time_entries for update
  using (
    owner_id = (select public.account_id())
    and (select public.billing_ok())
    and (select public.plan_allows_me('timesheets'))
    and (select public.can_feature('timesheets'))
  )
  with check (
    owner_id = (select public.account_id())
    and (select public.billing_ok())
    and (select public.plan_allows_me('timesheets'))
    and (select public.can_feature('timesheets'))
  );
create policy "delete plan rows" on public.time_entries for delete
  using (
    owner_id = (select public.account_id())
    and (select public.billing_ok())
    and (select public.plan_allows_me('timesheets'))
    and (select public.can_feature('timesheets'))
  );

create policy "read plan rows" on public.purchase_orders for select
  using (
    owner_id = (select public.account_id())
    and (select public.billing_can_read())
    and (select public.can_feature('purchase_orders'))
  );
create policy "insert plan rows" on public.purchase_orders for insert
  with check (
    owner_id = (select public.account_id())
    and (select public.billing_ok())
    and (select public.plan_allows_me('purchase_orders'))
    and (select public.can_feature('purchase_orders'))
  );
create policy "update plan rows" on public.purchase_orders for update
  using (
    owner_id = (select public.account_id())
    and (select public.billing_ok())
    and (select public.plan_allows_me('purchase_orders'))
    and (select public.can_feature('purchase_orders'))
  )
  with check (
    owner_id = (select public.account_id())
    and (select public.billing_ok())
    and (select public.plan_allows_me('purchase_orders'))
    and (select public.can_feature('purchase_orders'))
  );
create policy "delete plan rows" on public.purchase_orders for delete
  using (
    owner_id = (select public.account_id())
    and (select public.billing_ok())
    and (select public.plan_allows_me('purchase_orders'))
    and (select public.can_feature('purchase_orders'))
  );

create policy "read plan rows" on public.service_plans for select
  using (
    owner_id = (select public.account_id())
    and (select public.billing_can_read())
    and (select public.can_feature('plans'))
  );
create policy "insert plan rows" on public.service_plans for insert
  with check (
    owner_id = (select public.account_id())
    and (select public.billing_ok())
    and (select public.plan_allows_me('service_plans'))
    and (select public.can_feature('plans'))
  );
create policy "update plan rows" on public.service_plans for update
  using (
    owner_id = (select public.account_id())
    and (select public.billing_ok())
    and (select public.plan_allows_me('service_plans'))
    and (select public.can_feature('plans'))
  )
  with check (
    owner_id = (select public.account_id())
    and (select public.billing_ok())
    and (select public.plan_allows_me('service_plans'))
    and (select public.can_feature('plans'))
  );
create policy "delete plan rows" on public.service_plans for delete
  using (
    owner_id = (select public.account_id())
    and (select public.billing_ok())
    and (select public.plan_allows_me('service_plans'))
    and (select public.can_feature('plans'))
  );

-- Invite codes are secrets. Owners and managers can read them. Accepting an
-- invite still goes through accept_invite(), which does not use this policy.
drop policy if exists "read invites" on public.invites;
create policy "read invites" on public.invites for select
  using (
    owner_id = (select public.account_id())
    and (select public.is_manager())
  );
