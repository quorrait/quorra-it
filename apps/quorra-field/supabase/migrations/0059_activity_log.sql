-- Owner activity log: every change staff make (by trigger) and every search they run (by the app).
-- Only the business owner can read it. Nobody can edit or delete rows from the app.
-- Not applied from this repo. Run it in Supabase after merge.

create table if not exists public.activity_log (
  id bigint generated always as identity primary key,
  owner_id uuid not null default public.account_id(),
  actor_id uuid default auth.uid(),
  actor_name text,
  kind text not null check (kind in ('change', 'search')),
  action text not null,
  entity text not null,
  detail text,
  created_at timestamptz not null default now()
);
create index if not exists activity_log_owner_time on public.activity_log (owner_id, created_at desc);
alter table public.activity_log enable row level security;

drop policy if exists "owner reads log" on public.activity_log;
create policy "owner reads log" on public.activity_log for select
  using (owner_id = public.account_id() and auth.uid() = public.account_id());

drop policy if exists "staff log searches" on public.activity_log;
create policy "staff log searches" on public.activity_log for insert
  with check (kind = 'search' and owner_id = public.account_id() and actor_id = auth.uid());

revoke update, delete, truncate on public.activity_log from anon, authenticated;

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
    where k not in ('updated_at') and rec -> k is distinct from prev -> k;
    if changed is null then return new; end if;
    label := label || ' (' || changed || ')';
  end if;
  insert into public.activity_log (owner_id, actor_id, actor_name, kind, action, entity, detail)
  values (owner, auth.uid(), coalesce(who, 'system'), 'change', lower(tg_op), tg_table_name, left(label, 300));
  return coalesce(new, old);
end $$;
revoke all on function public.log_change() from public, anon, authenticated;

do $$
declare t text;
begin
  foreach t in array array['customers','jobs','invoices','estimates','payments','leads','price_items','team_members','time_entries','purchase_orders','service_plans','doc_templates','business']
  loop
    if to_regclass('public.' || t) is not null then
      execute format('drop trigger if exists log_change on public.%I', t);
      execute format('create trigger log_change after insert or update or delete on public.%I for each row execute function public.log_change()', t);
    end if;
  end loop;
end $$;
