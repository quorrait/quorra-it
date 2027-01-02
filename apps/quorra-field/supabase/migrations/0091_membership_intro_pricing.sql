-- Optional first-year intro pricing for membership plans.
-- Monthly intro uses a repeating Stripe coupon for monthly_intro_months.
-- Yearly intro uses a once coupon on the first invoice.
-- Snapshot columns on memberships keep the intro the customer agreed to.
-- Not applied from this repo. Run it in Supabase after 0090.
-- Then deploy membership-checkout, membership-manage, membership-portal,
-- portal-view, quote-view, and stripe-webhook.

alter table public.membership_plans
  add column if not exists monthly_intro_price_cents integer,
  add column if not exists monthly_intro_months integer,
  add column if not exists yearly_intro_price_cents integer;

alter table public.membership_plans drop constraint if exists membership_plans_monthly_intro_price;
alter table public.membership_plans add constraint membership_plans_monthly_intro_price
  check (
    monthly_intro_price_cents is null
    or (
      monthly_price_cents is not null
      and monthly_intro_price_cents > 0
      and monthly_intro_price_cents < monthly_price_cents
    )
  );

alter table public.membership_plans drop constraint if exists membership_plans_monthly_intro_months;
alter table public.membership_plans add constraint membership_plans_monthly_intro_months
  check (
    monthly_intro_months is null
    or (monthly_intro_months >= 1 and monthly_intro_months <= 24)
  );

alter table public.membership_plans drop constraint if exists membership_plans_yearly_intro_price;
alter table public.membership_plans add constraint membership_plans_yearly_intro_price
  check (
    yearly_intro_price_cents is null
    or (
      yearly_price_cents is not null
      and yearly_intro_price_cents > 0
      and yearly_intro_price_cents < yearly_price_cents
    )
  );

comment on column public.membership_plans.monthly_intro_price_cents is
  'Optional monthly intro price in cents. Must be greater than 0 and less than monthly_price_cents.';
comment on column public.membership_plans.monthly_intro_months is
  'How many months the monthly intro price lasts. 1 to 24. Null means 12 when an intro price is set.';
comment on column public.membership_plans.yearly_intro_price_cents is
  'Optional first-year price in cents. Must be greater than 0 and less than yearly_price_cents.';

alter table public.memberships
  add column if not exists intro_price_cents integer,
  add column if not exists intro_months integer,
  add column if not exists intro_ends_at timestamptz;

alter table public.memberships drop constraint if exists memberships_intro_price;
alter table public.memberships add constraint memberships_intro_price
  check (intro_price_cents is null or intro_price_cents > 0);

alter table public.memberships drop constraint if exists memberships_intro_months;
alter table public.memberships add constraint memberships_intro_months
  check (intro_months is null or (intro_months >= 1 and intro_months <= 24));

comment on column public.memberships.intro_price_cents is
  'Intro price charged at signup, in cents. Null when the customer joined at the regular price.';
comment on column public.memberships.intro_months is
  'Months the monthly intro lasted. Null for yearly intro or when there was no intro.';
comment on column public.memberships.intro_ends_at is
  'When the intro price stops. After this instant, displays and fees use the regular price_cents.';

notify pgrst, 'reload schema';
