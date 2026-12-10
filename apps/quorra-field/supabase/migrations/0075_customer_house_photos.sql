-- One house photo per customer, taken by someone on the job.
-- The file lives in the private house-photos bucket at {owner_id}/{customer_id}.jpg.
-- The app shows that photo instead of Google when the row exists.
-- Not applied from this repo. Run it in Supabase after merge. Do not deploy with this change.

insert into storage.buckets (id, name, public, file_size_limit)
values ('house-photos', 'house-photos', false, 5242880)
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit;

create table public.customer_house_photos (
  customer_id uuid primary key references public.customers (id) on delete cascade,
  owner_id uuid not null default public.account_id() references auth.users (id) on delete cascade,
  storage_path text not null,
  updated_at timestamptz not null default now(),
  constraint customer_house_photos_path check (
    storage_path = owner_id::text || '/' || customer_id::text || '.jpg'
  )
);

comment on table public.customer_house_photos is
  'Front-of-house photo taken on site. storage_path is {owner_id}/{customer_id}.jpg in the house-photos bucket.';

create index customer_house_photos_owner_id_idx on public.customer_house_photos (owner_id);

alter table public.customer_house_photos enable row level security;

-- The customer has to belong to the same business as the path.
create or replace function public.customer_house_photo_guard()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if not exists (
    select 1 from public.customers c
    where c.id = new.customer_id and c.owner_id = new.owner_id
  ) then
    raise exception 'customer does not belong to this account';
  end if;
  if tg_op = 'UPDATE' then
    new.updated_at := now();
  end if;
  return new;
end $$;

create trigger customer_house_photos_guard
  before insert or update on public.customer_house_photos
  for each row execute function public.customer_house_photo_guard();

revoke all on function public.customer_house_photo_guard() from public, anon;
grant execute on function public.customer_house_photo_guard() to authenticated;

-- Same business scope as jobs and customers: account_id(), billing, and the screen that shows the house.
create policy "read customer_house_photos" on public.customer_house_photos
  for select to authenticated
  using (
    owner_id = (select public.account_id())
    and (select public.billing_can_read())
    and (select public.can_any(array['jobs', 'customers', 'leads', 'calendar']))
  );

create policy "insert customer_house_photos" on public.customer_house_photos
  for insert to authenticated
  with check (
    owner_id = (select public.account_id())
    and (select public.billing_ok())
    and (select public.can_any(array['jobs', 'customers']))
  );

create policy "update customer_house_photos" on public.customer_house_photos
  for update to authenticated
  using (
    owner_id = (select public.account_id())
    and (select public.billing_ok())
    and (select public.can_any(array['jobs', 'customers']))
  )
  with check (
    owner_id = (select public.account_id())
    and (select public.billing_ok())
    and (select public.can_any(array['jobs', 'customers']))
  );

create policy "delete customer_house_photos" on public.customer_house_photos
  for delete to authenticated
  using (
    owner_id = (select public.account_id())
    and (select public.billing_ok())
    and (select public.can_any(array['jobs', 'customers']))
  );

revoke all on table public.customer_house_photos from public, anon, authenticated;
grant select, insert, update, delete on table public.customer_house_photos to authenticated;
grant select, insert, update, delete on table public.customer_house_photos to service_role;

-- Bucket objects use the business owner id as the first folder, same account_id() the tables use.
create policy "read house photos"
  on storage.objects for select to authenticated
  using (
    bucket_id = 'house-photos'
    and (storage.foldername(name))[1] = (select public.account_id())::text
    and (select public.billing_can_read())
    and (select public.can_any(array['jobs', 'customers', 'leads', 'calendar']))
  );

create policy "insert house photos"
  on storage.objects for insert to authenticated
  with check (
    bucket_id = 'house-photos'
    and (storage.foldername(name))[1] = (select public.account_id())::text
    and (select public.billing_ok())
    and (select public.can_any(array['jobs', 'customers']))
  );

create policy "update house photos"
  on storage.objects for update to authenticated
  using (
    bucket_id = 'house-photos'
    and (storage.foldername(name))[1] = (select public.account_id())::text
    and (select public.billing_ok())
    and (select public.can_any(array['jobs', 'customers']))
  )
  with check (
    bucket_id = 'house-photos'
    and (storage.foldername(name))[1] = (select public.account_id())::text
    and (select public.billing_ok())
    and (select public.can_any(array['jobs', 'customers']))
  );

create policy "delete house photos"
  on storage.objects for delete to authenticated
  using (
    bucket_id = 'house-photos'
    and (storage.foldername(name))[1] = (select public.account_id())::text
    and (select public.billing_ok())
    and (select public.can_any(array['jobs', 'customers']))
  );

do $$
begin
  if to_regprocedure('public.log_change()') is not null then
    execute 'drop trigger if exists log_change on public.customer_house_photos';
    execute 'create trigger log_change after insert or update or delete on public.customer_house_photos for each row execute function public.log_change()';
  end if;
end $$;

notify pgrst, 'reload schema';
