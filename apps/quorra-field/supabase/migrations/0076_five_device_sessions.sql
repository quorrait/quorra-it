-- Up to 5 active devices per login.
-- 0020 stored one user_sessions row per user (primary key user_id) and the
-- app signed out any browser whose qd-sid did not match. Existing rows stay;
-- each becomes that login's first device.
-- Not applied from this repo. Run it in Supabase after merge.

do $$
declare
  pk_cols text;
begin
  select string_agg(a.attname, ',' order by k.ord)
    into pk_cols
  from pg_index i
  join pg_class c on c.oid = i.indrelid
  join pg_namespace n on n.oid = c.relnamespace
  join lateral unnest(i.indkey) with ordinality as k(attnum, ord) on true
  join pg_attribute a on a.attrelid = c.oid and a.attnum = k.attnum
  where n.nspname = 'public'
    and c.relname = 'user_sessions'
    and i.indisprimary;

  if pk_cols is distinct from 'user_id,session_id' then
    alter table public.user_sessions drop constraint if exists user_sessions_pkey;
    alter table public.user_sessions
      add constraint user_sessions_pkey primary key (user_id, session_id);
  end if;
end $$;

create index if not exists user_sessions_user_recent_idx
  on public.user_sessions (user_id, updated_at desc, session_id desc);

comment on table public.user_sessions is
  'Device sign-ins for one login. claim_device_session keeps the five most recently used.';

alter table public.user_sessions enable row level security;

revoke all on table public.user_sessions from anon;
grant select, insert, update, delete on table public.user_sessions to authenticated;

drop policy if exists "own session" on public.user_sessions;
drop policy if exists "select own device sessions" on public.user_sessions;
drop policy if exists "insert own device sessions" on public.user_sessions;
drop policy if exists "update own device sessions" on public.user_sessions;
drop policy if exists "delete own device sessions" on public.user_sessions;

create policy "select own device sessions"
  on public.user_sessions
  for select
  to authenticated
  using ((select auth.uid()) = user_id);

create policy "insert own device sessions"
  on public.user_sessions
  for insert
  to authenticated
  with check ((select auth.uid()) = user_id);

create policy "update own device sessions"
  on public.user_sessions
  for update
  to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

create policy "delete own device sessions"
  on public.user_sessions
  for delete
  to authenticated
  using ((select auth.uid()) = user_id);

-- Claim and prune in one transaction so two sign-ins cannot both keep a 6th device.
create or replace function public.claim_device_session(p_session_id text)
returns void
language plpgsql
security invoker
set search_path = public
as $$
declare
  uid uuid := (select auth.uid());
begin
  if uid is null then
    raise exception 'Not signed in';
  end if;
  if p_session_id is null or length(btrim(p_session_id)) = 0 or length(p_session_id) > 128 then
    raise exception 'Bad session';
  end if;

  perform pg_advisory_xact_lock(hashtext('public.user_sessions'), hashtext(uid::text));

  insert into public.user_sessions (user_id, session_id, updated_at)
  values (uid, p_session_id, now())
  on conflict (user_id, session_id)
  do update set updated_at = excluded.updated_at;

  delete from public.user_sessions us
  where us.user_id = uid
    and us.session_id in (
      select s.session_id
      from public.user_sessions s
      where s.user_id = uid
      order by s.updated_at desc, s.session_id desc
      offset 5
    );
end;
$$;

comment on function public.claim_device_session(text) is
  'Registers this device and drops the least recently used sessions past the 5-device cap.';

revoke all on function public.claim_device_session(text) from public, anon;
grant execute on function public.claim_device_session(text) to authenticated;

notify pgrst, 'reload schema';
