-- Who a Hub announcement is for.
-- Null means every Dispatch business. A list means only those business owner ids.
-- Existing rows stay null, so they keep showing for everyone.
-- Apply 0063 first. Not applied from this repo. Run it in Supabase after merge.

alter table public.announcements
  add column if not exists target_owner_ids uuid[];

comment on column public.announcements.target_owner_ids is
  'Null means every business. Otherwise only these business owner ids.';

drop policy if exists "read current announcements" on public.announcements;
create policy "read current announcements"
  on public.announcements
  for select
  to authenticated
  using (
    active
    and starts_at <= now()
    and (ends_at is null or ends_at > now())
    and (
      target_owner_ids is null
      or public.account_id() = any (target_owner_ids)
    )
  );

notify pgrst, 'reload schema';
