-- Membership charges and refunds, shown on the membership list.
-- Written by membership-manage (refund) and the Connect webhook (invoice.paid, charge.refunded).
-- Clients can read. They cannot insert or change a refund.
-- Not applied from this repo. Run it in Supabase after merge.

create table public.membership_payments (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id) on delete cascade,
  membership_id uuid not null references public.memberships (id) on delete cascade,
  customer_id uuid not null references public.customers (id) on delete cascade,
  amount_cents int not null check (amount_cents > 0),
  refunded_cents int not null default 0 check (refunded_cents >= 0 and refunded_cents <= amount_cents),
  stripe_invoice_id text unique,
  stripe_charge_id text unique,
  stripe_payment_intent_id text,
  stripe_refund_id text,
  paid_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);

comment on table public.membership_payments is
  'A paid membership invoice on the contractor''s connected Stripe account, plus how much of it has been refunded.';

create index membership_payments_owner_id_idx on public.membership_payments (owner_id);
create index membership_payments_customer_id_idx on public.membership_payments (customer_id);
create index membership_payments_membership_paid_idx on public.membership_payments (membership_id, paid_at desc);

create or replace function public.membership_payment_refs()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if not exists (
    select 1 from public.memberships m
    where m.id = new.membership_id
      and m.owner_id = new.owner_id
      and m.customer_id = new.customer_id
  ) then
    raise exception 'membership does not belong to this customer';
  end if;
  return new;
end $$;

create trigger membership_payments_refs
  before insert or update on public.membership_payments
  for each row execute function public.membership_payment_refs();

revoke all on function public.membership_payment_refs() from public, anon;
grant execute on function public.membership_payment_refs() to authenticated;

alter table public.membership_payments enable row level security;

create policy "read membership payments" on public.membership_payments for select
  using (
    owner_id = (select public.account_id())
    and (select public.billing_can_read())
    and (select public.can_any(array['plans', 'estimates', 'invoices']))
  );

revoke all on table public.membership_payments from anon, authenticated;
grant select on table public.membership_payments to authenticated;
grant all on table public.membership_payments to service_role;

notify pgrst, 'reload schema';
