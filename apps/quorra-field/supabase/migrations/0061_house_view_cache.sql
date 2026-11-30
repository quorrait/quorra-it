-- Private cache of outside-the-house photos, and a per-user cap on Google cache misses.
-- The house-view edge function (service role) is the only reader and writer.
-- Apply this before deploying that function.
--
-- Bucket objects: <sha256>.jpg is the picture. <sha256>.marker is either
-- "no street view, used satellite" or "none" (no picture). The bucket is private
-- and has no storage policies, so anon and authenticated cannot read or write it.

insert into storage.buckets (id, name, public, file_size_limit)
values ('house-views', 'house-views', false, 5242880)
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit;

create table if not exists public.house_view_misses (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now()
);

create index if not exists house_view_misses_user_created
  on public.house_view_misses (user_id, created_at);

alter table public.house_view_misses enable row level security;

-- No policies. Clients cannot see or change rows. service_role bypasses RLS.
revoke all on table public.house_view_misses from public, anon, authenticated;
grant select, insert, delete on table public.house_view_misses to service_role;

revoke all on sequence public.house_view_misses_id_seq from public, anon, authenticated;
grant usage, select on sequence public.house_view_misses_id_seq to service_role;

notify pgrst, 'reload schema';
