-- Quo contact names. When a customer is added or their name, phone or email
-- changes, a queue row is written. quo-sync-contact reads it and creates or
-- updates the Quo contact. The API key stays in business_quo.
-- Not applied from this repo. Run it in Supabase before deploying quo-sync-contact.
-- plan_allows (0069) still decides who may use Quo. This file does not change that.

alter table public.customers
  add column if not exists quo_contact_id text;

alter table public.customers
  drop constraint if exists customers_quo_contact_id_len;
alter table public.customers
  add constraint customers_quo_contact_id_len
  check (quo_contact_id is null or char_length(quo_contact_id) between 1 and 200);

comment on column public.customers.quo_contact_id is
  'Quo contact id for this customer. Set by quo-sync-contact. Clients cannot change it.';

-- One sync at a time per business, so an import does not burst past Quo's 10 requests/second.
alter table public.business_quo
  add column if not exists contact_sync_until timestamptz;

comment on column public.business_quo.contact_sync_until is
  'While this is in the future, quo-sync-contact is already updating contacts for this business.';

create unique index if not exists customers_owner_quo_contact_uniq
  on public.customers (owner_id, quo_contact_id)
  where quo_contact_id is not null;

-- A signed-in save cannot point a customer at a different Quo contact, or clear one.
create or replace function public.guard_customer_quo_contact_id()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if tg_op is null then
    return null;
  end if;
  if current_user in ('authenticated', 'anon') then
    if tg_op = 'INSERT' then
      new.quo_contact_id := null;
    else
      new.quo_contact_id := old.quo_contact_id;
    end if;
  end if;
  return new;
end $$;

drop trigger if exists customers_guard_quo_contact_id on public.customers;
create trigger customers_guard_quo_contact_id
  before insert or update on public.customers
  for each row execute function public.guard_customer_quo_contact_id();

revoke all on function public.guard_customer_quo_contact_id() from public, anon;
grant execute on function public.guard_customer_quo_contact_id() to authenticated, service_role;

-- Retry queue. The trigger inserts. The edge function updates and deletes.
-- Authenticated staff can read their own rows. They cannot write them.
create table if not exists public.quo_contact_sync (
  customer_id uuid primary key references public.customers (id) on delete cascade,
  owner_id uuid not null references auth.users (id) on delete cascade,
  attempts int not null default 0,
  last_error text,
  not_before timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table public.quo_contact_sync is
  'Customers waiting to be created or updated in Quo. Service role writes. Staff can read their own.';

create index if not exists quo_contact_sync_owner_due_idx
  on public.quo_contact_sync (owner_id, not_before);

alter table public.quo_contact_sync enable row level security;

revoke all on table public.quo_contact_sync from public, anon, authenticated;
grant select on table public.quo_contact_sync to authenticated;
grant select, insert, update, delete on table public.quo_contact_sync to service_role;

drop policy if exists "read quo contact sync" on public.quo_contact_sync;
create policy "read quo contact sync" on public.quo_contact_sync
  for select to authenticated
  using (owner_id = (select public.account_id()));

-- Queue a sync when the name, phone or email changes and Quo is connected.
-- Any error here is swallowed so the customer save still commits.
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
  after insert or update of name, phone, email on public.customers
  for each row execute function public.enqueue_quo_contact_sync();

revoke all on function public.enqueue_quo_contact_sync() from public, anon;
grant execute on function public.enqueue_quo_contact_sync() to authenticated, service_role;

-- A Quo id written by the server is not a staff edit.
create or replace function public.log_change() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  rec jsonb := to_jsonb(coalesce(new, old));
  prev jsonb := case when tg_op = 'UPDATE' then to_jsonb(old) else null end;
  owner uuid := coalesce((rec ->> 'owner_id')::uuid, null);
  who text;
  label text;
  changed text;
begin
  if owner is null then return coalesce(new, old); end if;
  select email into who from auth.users where id = auth.uid();
  label := coalesce(rec ->> 'number', rec ->> 'name', rec ->> 'title', rec ->> 'description', left(rec ->> 'id', 8));
  if tg_op = 'UPDATE' then
    select string_agg(k, ', ' order by k) into changed
    from jsonb_object_keys(rec) k
    where k not in ('updated_at', 'quo_contact_id') and rec -> k is distinct from prev -> k;
    if changed is null then return new; end if;
    label := label || ' (' || changed || ')';
  end if;
  insert into public.activity_log (owner_id, actor_id, actor_name, kind, action, entity, detail)
  values (owner, auth.uid(), coalesce(who, 'system'), 'change', lower(tg_op), tg_table_name, left(label, 300));
  return coalesce(new, old);
end $$;

revoke all on function public.log_change() from public, anon, authenticated;

notify pgrst, 'reload schema';
