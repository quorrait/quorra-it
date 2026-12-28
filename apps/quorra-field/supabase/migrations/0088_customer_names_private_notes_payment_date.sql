-- First and last name on customers, private job notes, and a payment date
-- for cash/check. Not applied from this repo. Run it in Supabase after 0087.
-- Then deploy quo-sync-contact and book-create.

-- ---------- Customer first and last name ----------

alter table public.customers
  add column if not exists first_name text not null default '',
  add column if not exists last_name text not null default '';

comment on column public.customers.first_name is
  'Given name. name stays the full display name for older screens, search, and documents.';
comment on column public.customers.last_name is
  'Family name. Empty for a single-word name.';

-- Split "Jane Doe" on the first space. A single word stays in first_name.
create or replace function public.split_customer_name(p_name text, out first_name text, out last_name text)
language plpgsql
immutable
set search_path = public
as $$
declare
  trimmed text := btrim(regexp_replace(coalesce(p_name, ''), '\s+', ' ', 'g'));
  gap int;
begin
  if trimmed = '' then
    first_name := '';
    last_name := '';
    return;
  end if;
  gap := position(' ' in trimmed);
  if gap = 0 then
    first_name := trimmed;
    last_name := '';
    return;
  end if;
  first_name := left(trimmed, gap - 1);
  last_name := btrim(substr(trimmed, gap + 1));
end $$;

revoke all on function public.split_customer_name(text) from public, anon;
grant execute on function public.split_customer_name(text) to authenticated, service_role;

update public.customers c
set
  first_name = s.first_name,
  last_name = s.last_name
from (
  select cu.id as cid, p.first_name, p.last_name
  from public.customers cu
  cross join lateral public.split_customer_name(cu.name) p
) s
where s.cid = c.id and c.first_name = '' and c.last_name = '';

-- Keep name, first_name, and last_name in step. A save that only sends name
-- still fills the parts. A save that sends the parts rewrites name.
create or replace function public.sync_customer_names()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  parts record;
  joined text;
begin
  if tg_op is null then
    return null;
  end if;

  new.first_name := btrim(coalesce(new.first_name, ''));
  new.last_name := btrim(coalesce(new.last_name, ''));
  new.name := btrim(regexp_replace(coalesce(new.name, ''), '\s+', ' ', 'g'));

  if tg_op = 'INSERT' then
    if new.first_name = '' and new.last_name = '' and new.name <> '' then
      select * into parts from public.split_customer_name(new.name);
      new.first_name := parts.first_name;
      new.last_name := parts.last_name;
    end if;
  elsif tg_op = 'UPDATE' then
    if (new.first_name is distinct from old.first_name or new.last_name is distinct from old.last_name)
       and (new.first_name <> '' or new.last_name <> '') then
      null; -- parts win
    elsif new.name is distinct from old.name and new.name <> '' then
      select * into parts from public.split_customer_name(new.name);
      new.first_name := parts.first_name;
      new.last_name := parts.last_name;
    end if;
  end if;

  joined := btrim(concat_ws(' ', nullif(new.first_name, ''), nullif(new.last_name, '')));
  if joined <> '' then
    new.name := joined;
  elsif new.name = '' then
    raise exception 'Add a name';
  end if;
  return new;
end $$;

drop trigger if exists customers_sync_names on public.customers;
create trigger customers_sync_names
  before insert or update on public.customers
  for each row execute function public.sync_customer_names();

revoke all on function public.sync_customer_names() from public, anon;
grant execute on function public.sync_customer_names() to authenticated, service_role;

-- Queue Quo when the stored name parts change, not only the combined name.
create or replace function public.enqueue_quo_contact_sync()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op is null then
    return null;
  end if;
  if tg_op = 'UPDATE'
     and new.name is not distinct from old.name
     and new.first_name is not distinct from old.first_name
     and new.last_name is not distinct from old.last_name
     and new.phone is not distinct from old.phone
     and new.email is not distinct from old.email then
    return new;
  end if;
  if not exists (
    select 1 from public.business_quo q
    where q.owner_id = new.owner_id
      and q.connected_at is not null
      and q.phone_number_id is not null
  ) then
    return new;
  end if;
  insert into public.quo_contact_sync (customer_id, owner_id, attempts, last_error, not_before, updated_at)
  values (new.id, new.owner_id, 0, null, now(), now())
  on conflict (customer_id) do update
    set owner_id = excluded.owner_id,
        attempts = 0,
        last_error = null,
        not_before = now(),
        updated_at = now();
  return new;
exception when others then
  raise warning 'quo contact enqueue failed: %', sqlerrm;
  return new;
end $$;

drop trigger if exists customers_enqueue_quo_contact_sync on public.customers;
create trigger customers_enqueue_quo_contact_sync
  after insert or update of name, first_name, last_name, phone, email on public.customers
  for each row execute function public.enqueue_quo_contact_sync();

revoke all on function public.enqueue_quo_contact_sync() from public, anon;
grant execute on function public.enqueue_quo_contact_sync() to authenticated, service_role;

-- ---------- Private job notes ----------

alter table public.jobs
  add column if not exists private_notes text not null default '';

comment on column public.jobs.private_notes is
  'Internal notes for the business. Never shown on quotes, invoices, PDFs, email, texts, the customer portal, or calendar feeds.';

-- ---------- Payment date for cash, check, and other ----------

drop function if exists public.record_payment(uuid, int, text);

create or replace function public.record_payment(
  p_invoice_id uuid,
  p_amount_cents int,
  p_method text,
  p_paid_at timestamptz default null
)
returns public.payments
language plpgsql
security definer
set search_path = public
as $$
declare
  inv public.invoices;
  paid bigint;
  out public.payments;
  reason text;
  paid_at timestamptz;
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
  if inv.job_id is not null then
    reason := public.job_checklist_block_reason(inv.job_id);
    if reason is not null then raise exception '%', reason; end if;
  end if;
  select coalesce(sum(amount_cents), 0) into paid from public.payments where invoice_id = inv.id;
  if p_amount_cents <= 0 or paid + p_amount_cents > public.invoice_total_cents(inv) then
    raise exception 'amount is more than the balance due';
  end if;
  paid_at := coalesce(p_paid_at, now());
  insert into public.payments (owner_id, invoice_id, amount_cents, method, paid_at)
  values (inv.owner_id, inv.id, p_amount_cents, p_method, paid_at) returning * into out;
  return out;
end $$;

revoke all on function public.record_payment(uuid, int, text, timestamptz) from public, anon;
grant execute on function public.record_payment(uuid, int, text, timestamptz) to authenticated;

notify pgrst, 'reload schema';
