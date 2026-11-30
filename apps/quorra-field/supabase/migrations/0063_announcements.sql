-- Hub announcements shown at the top of Quorra Dispatch.
-- Signed-in people can read the ones that are live. The app cannot insert, update, or delete them.
-- Not applied from this repo. Run it in Supabase after merge.

create table if not exists public.announcements (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  body text not null,
  level text not null default 'info' check (level in ('info', 'success', 'warning', 'critical')),
  starts_at timestamptz not null default now(),
  ends_at timestamptz,
  active boolean not null default true,
  created_at timestamptz default now(),
  created_by text,
  link_url text,
  link_label text,
  dismissible boolean not null default true
);

alter table public.announcements enable row level security;

revoke all on table public.announcements from anon, authenticated;
grant select on table public.announcements to authenticated;

drop policy if exists "read current announcements" on public.announcements;
create policy "read current announcements"
  on public.announcements
  for select
  to authenticated
  using (
    active
    and starts_at <= now()
    and (ends_at is null or ends_at > now())
  );

notify pgrst, 'reload schema';
