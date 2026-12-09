-- Customer memberships (a contractor's Care Plan and the like).
-- These are NOT public.subscriptions. That table is Quorra billing the contractor.
-- A membership is billed on the contractor's own connected Stripe account, with no application fee.
-- plan_allows starts from 0069_integrations_plan.sql, with memberships added for Essentials and Enterprise.
-- guard_business_server_cols starts from 0068_feature_overrides.sql.
-- Not applied from this repo. Run it in Supabase after merge.

alter table public.business
  add column if not exists membership_portal_config_id text;

comment on column public.business.membership_portal_config_id is
  'Stripe Billing Portal configuration on the connected account. Server-managed.';

create or replace function public.plan_allows(p_owner uuid, p_feature text) returns boolean
language sql stable security definer set search_path = public as $$
  select case public.plan_id_of(p_owner)
    when 'enterprise' then p_feature in (
      'booking', 'reminders', 'reschedule_texts', 'timesheets', 'purchase_orders', 'service_plans',
      'memberships', 'qbo', 'custom_layout', 'reports', 'booking_rules', 'integrations')
    when 'essentials' then p_feature in (
      'booking', 'reminders', 'reschedule_texts', 'timesheets', 'purchase_orders', 'service_plans',
      'memberships', 'custom_layout', 'booking_rules')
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
      new.membership_portal_config_id := null;
    elsif new.stripe_account_id is distinct from old.stripe_account_id
       or new.stripe_connected is distinct from old.stripe_connected
       or new.terminal_location_id is distinct from old.terminal_location_id
       or new.qbo_connected is distinct from old.qbo_connected
       or new.qbo_company is distinct from old.qbo_company
       or new.calendar_token is distinct from old.calendar_token
       or new.terms_accepted_at is distinct from old.terms_accepted_at
       or new.terms_version is distinct from old.terms_version
       or new.feature_overrides is distinct from old.feature_overrides
       or new.membership_portal_config_id is distinct from old.membership_portal_config_id then
      raise exception 'This setting is managed by the server';
    end if;
  end if;
  return new;
end $$;

revoke execute on function public.guard_business_server_cols() from public, anon, authenticated;

-- Catalog the contractor sells. Stripe product and price ids are written by edge functions only.
create table public.membership_plans (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default public.account_id() references auth.users (id) on delete cascade,
  name text not null check (length(btrim(name)) > 0),
  description text not null default '',
  perks text not null default '',
  monthly_price_cents int check (monthly_price_cents is null or (monthly_price_cents >= 50 and monthly_price_cents <= 99999999)),
  yearly_price_cents int check (yearly_price_cents is null or (yearly_price_cents >= 50 and yearly_price_cents <= 99999999)),
  active boolean not null default true,
  include_visits boolean not null default false,
  visit_title text not null default '',
  visit_interval_months int check (visit_interval_months is null or visit_interval_months > 0),
  visit_price_cents int not null default 0 check (visit_price_cents >= 0),
  stripe_product_id text,
  stripe_price_month_id text,
  stripe_price_year_id text,
  created_at timestamptz not null default now(),
  constraint membership_plans_has_price check (monthly_price_cents is not null or yearly_price_cents is not null),
  constraint membership_plans_visits check (
    not include_visits
    or (visit_interval_months is not null and length(btrim(visit_title)) > 0)
  )
);

-- Fixed member price for one price-book item, or a percent off a price-book category.
create table public.membership_price_rules (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default public.account_id() references auth.users (id) on delete cascade,
  plan_id uuid not null references public.membership_plans (id) on delete cascade,
  kind text not null check (kind in ('item', 'category')),
  price_item_id uuid references public.price_items (id) on delete cascade,
  category text check (category is null or category in ('Labor', 'Material', 'Service', 'Equipment')),
  member_price_cents int check (member_price_cents is null or member_price_cents >= 0),
  percent_off numeric(5,2) check (percent_off is null or (percent_off > 0 and percent_off <= 100)),
  created_at timestamptz not null default now(),
  constraint membership_price_rules_shape check (
    (kind = 'item' and price_item_id is not null and member_price_cents is not null and category is null and percent_off is null)
    or
    (kind = 'category' and category is not null and percent_off is not null and price_item_id is null and member_price_cents is null)
  )
);

create unique index membership_price_rules_item_uidx
  on public.membership_price_rules (plan_id, price_item_id) where kind = 'item';
create unique index membership_price_rules_category_uidx
  on public.membership_price_rules (plan_id, category) where kind = 'category';

-- One customer's subscription. Written by edge functions (service role). Clients can read.
create table public.memberships (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id) on delete cascade,
  customer_id uuid not null references public.customers (id) on delete cascade,
  plan_id uuid not null references public.membership_plans (id) on delete restrict,
  status text not null default 'incomplete' check (status in ('incomplete', 'active', 'past_due', 'canceled')),
  interval text not null check (interval in ('month', 'year')),
  price_cents int not null check (price_cents >= 0),
  stripe_customer_id text,
  stripe_subscription_id text,
  stripe_checkout_session_id text,
  current_period_end timestamptz,
  cancel_at_period_end boolean not null default false,
  canceled_at timestamptz,
  terms_accepted_at timestamptz,
  terms_version text,
  ack_sent_at timestamptz,
  service_plan_id uuid references public.service_plans (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index memberships_stripe_subscription_uidx
  on public.memberships (stripe_subscription_id) where stripe_subscription_id is not null;
create unique index memberships_one_open_uidx
  on public.memberships (customer_id) where status in ('incomplete', 'active', 'past_due');
create index memberships_owner_status_idx on public.memberships (owner_id, status);
create index memberships_customer_id_idx on public.memberships (customer_id);
create index memberships_plan_id_idx on public.memberships (plan_id);
create index memberships_service_plan_id_idx on public.memberships (service_plan_id);
create index membership_plans_owner_id_idx on public.membership_plans (owner_id);
create index membership_price_rules_owner_id_idx on public.membership_price_rules (owner_id);
create index membership_price_rules_plan_id_idx on public.membership_price_rules (plan_id);
create index membership_price_rules_price_item_id_idx on public.membership_price_rules (price_item_id);

create or replace function public.guard_membership_plan_stripe()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if current_user in ('authenticated', 'anon') then
    if tg_op = 'INSERT' then
      new.stripe_product_id := null;
      new.stripe_price_month_id := null;
      new.stripe_price_year_id := null;
    else
      new.stripe_product_id := old.stripe_product_id;
      new.stripe_price_month_id := old.stripe_price_month_id;
      new.stripe_price_year_id := old.stripe_price_year_id;
    end if;
  end if;
  return new;
end $$;

create trigger membership_plans_stripe_guard
  before insert or update on public.membership_plans
  for each row execute function public.guard_membership_plan_stripe();

create or replace function public.membership_refs_owned()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if tg_table_name = 'membership_price_rules' then
    if not exists (select 1 from public.membership_plans p where p.id = new.plan_id and p.owner_id = new.owner_id) then
      raise exception 'plan does not belong to this account';
    end if;
    if new.price_item_id is not null and not exists (
      select 1 from public.price_items i where i.id = new.price_item_id and i.owner_id = new.owner_id
    ) then
      raise exception 'price item does not belong to this account';
    end if;
  elsif tg_table_name = 'memberships' then
    if not exists (select 1 from public.customers c where c.id = new.customer_id and c.owner_id = new.owner_id) then
      raise exception 'customer does not belong to this account';
    end if;
    if not exists (select 1 from public.membership_plans p where p.id = new.plan_id and p.owner_id = new.owner_id) then
      raise exception 'plan does not belong to this account';
    end if;
    if new.service_plan_id is not null and not exists (
      select 1 from public.service_plans s
      where s.id = new.service_plan_id and s.owner_id = new.owner_id and s.customer_id = new.customer_id
    ) then
      raise exception 'service plan does not belong to this customer';
    end if;
  end if;
  return new;
end $$;

create trigger membership_price_rules_refs
  before insert or update on public.membership_price_rules
  for each row execute function public.membership_refs_owned();

create trigger memberships_refs
  before insert or update on public.memberships
  for each row execute function public.membership_refs_owned();

create or replace function public.memberships_touch_updated_at()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.updated_at := now();
  return new;
end $$;

create trigger memberships_updated_at
  before update on public.memberships
  for each row execute function public.memberships_touch_updated_at();

-- Deleting the customer must not leave a card charging on Stripe.
create or replace function public.block_customer_delete_with_membership()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if exists (
    select 1 from public.memberships m
    where m.customer_id = old.id
      and m.status in ('incomplete', 'active', 'past_due')
  ) then
    raise exception 'Cancel this customer''s membership before deleting them. Their card is still being charged.';
  end if;
  return old;
end $$;

create trigger customers_block_open_membership
  before delete on public.customers
  for each row execute function public.block_customer_delete_with_membership();

revoke all on function public.guard_membership_plan_stripe() from public, anon;
revoke all on function public.membership_refs_owned() from public, anon;
revoke all on function public.memberships_touch_updated_at() from public, anon;
revoke all on function public.block_customer_delete_with_membership() from public, anon;
grant execute on function public.guard_membership_plan_stripe() to authenticated;
grant execute on function public.membership_refs_owned() to authenticated;
grant execute on function public.memberships_touch_updated_at() to authenticated;
grant execute on function public.block_customer_delete_with_membership() to authenticated;

alter table public.membership_plans enable row level security;
alter table public.membership_price_rules enable row level security;
alter table public.memberships enable row level security;

-- Read stays available after a downgrade so the office can still see who is a member.
-- Estimates and invoices need the rules too, including a sales login that cannot open the plans screen.
-- Writes require the memberships feature and the plans screen.
create policy "read membership plans" on public.membership_plans for select
  using (
    owner_id = (select public.account_id())
    and (select public.billing_can_read())
    and (select public.can_any(array['plans', 'estimates', 'invoices']))
  );
create policy "insert membership plans" on public.membership_plans for insert
  with check (
    owner_id = (select public.account_id())
    and (select public.billing_ok())
    and (select public.plan_allows_me('memberships'))
    and (select public.can_feature('plans'))
  );
create policy "update membership plans" on public.membership_plans for update
  using (
    owner_id = (select public.account_id())
    and (select public.billing_ok())
    and (select public.plan_allows_me('memberships'))
    and (select public.can_feature('plans'))
  )
  with check (
    owner_id = (select public.account_id())
    and (select public.billing_ok())
    and (select public.plan_allows_me('memberships'))
    and (select public.can_feature('plans'))
  );
create policy "delete membership plans" on public.membership_plans for delete
  using (
    owner_id = (select public.account_id())
    and (select public.billing_ok())
    and (select public.plan_allows_me('memberships'))
    and (select public.can_feature('plans'))
  );

create policy "read membership price rules" on public.membership_price_rules for select
  using (
    owner_id = (select public.account_id())
    and (select public.billing_can_read())
    and (select public.can_any(array['plans', 'estimates', 'invoices']))
  );
create policy "insert membership price rules" on public.membership_price_rules for insert
  with check (
    owner_id = (select public.account_id())
    and (select public.billing_ok())
    and (select public.plan_allows_me('memberships'))
    and (select public.can_feature('plans'))
  );
create policy "update membership price rules" on public.membership_price_rules for update
  using (
    owner_id = (select public.account_id())
    and (select public.billing_ok())
    and (select public.plan_allows_me('memberships'))
    and (select public.can_feature('plans'))
  )
  with check (
    owner_id = (select public.account_id())
    and (select public.billing_ok())
    and (select public.plan_allows_me('memberships'))
    and (select public.can_feature('plans'))
  );
create policy "delete membership price rules" on public.membership_price_rules for delete
  using (
    owner_id = (select public.account_id())
    and (select public.billing_ok())
    and (select public.plan_allows_me('memberships'))
    and (select public.can_feature('plans'))
  );

-- No client insert, update, or delete. Checkout, cancel, and the Connect webhook write these rows.
create policy "read memberships" on public.memberships for select
  using (
    owner_id = (select public.account_id())
    and (select public.billing_can_read())
    and (select public.can_any(array['plans', 'estimates', 'invoices']))
  );

revoke all on table public.membership_plans from anon, authenticated;
revoke all on table public.membership_price_rules from anon, authenticated;
revoke all on table public.memberships from anon, authenticated;
grant select, insert, update, delete on table public.membership_plans to authenticated;
grant select, insert, update, delete on table public.membership_price_rules to authenticated;
grant select on table public.memberships to authenticated;
grant all on table public.membership_plans, public.membership_price_rules, public.memberships to service_role;

notify pgrst, 'reload schema';
