-- Manual check for migration 0057. Run in the SQL editor. It does not change data.
-- Expect: "feature access checks passed"
do $$
declare n int;
begin
  if not exists (
    select 1 from pg_proc p join pg_namespace ns on ns.oid = p.pronamespace
    where ns.nspname = 'public' and p.proname = 'can_feature' and p.prosecdef
  ) then
    raise exception 'can_feature() is missing or is not security definer';
  end if;
  if has_function_privilege('anon', 'public.can_feature(text)', 'execute') then
    raise exception 'anon can still execute can_feature()';
  end if;
  select count(*) into n from pg_policies
  where schemaname = 'public'
    and tablename in ('invoices', 'estimates', 'customers')
    and cmd = 'SELECT'
    and (qual ilike '%can_feature%' or qual ilike '%can_any%');
  if n < 3 then
    raise exception 'invoice, estimate, and customer reads are not feature gated (% found)', n;
  end if;

  select count(*) into n from pg_policies
  where schemaname = 'public'
    and tablename in ('invoices', 'estimates', 'customers')
    and cmd = 'DELETE'
    and qual ilike '%is_manager%';
  if n < 3 then
    raise exception 'deletes are no longer limited to managers';
  end if;

  if not exists (
    select 1 from pg_policies
    where schemaname = 'public' and tablename = 'jobs' and cmd = 'SELECT'
      and (qual ilike '%can_any%' or qual ilike '%can_feature%')
  ) then
    raise exception 'job reads are not feature gated';
  end if;

  if not exists (
    select 1 from pg_policies
    where schemaname = 'public' and tablename = 'invites' and cmd = 'SELECT' and qual ilike '%is_manager%'
  ) then
    raise exception 'invite reads are not limited to managers';
  end if;

  if not exists (
    select 1 from pg_proc p join pg_namespace ns on ns.oid = p.pronamespace
    where ns.nspname = 'public' and p.proname = 'accept_invite' and p.prosecdef
  ) then
    raise exception 'accept_invite() must stay security definer so invite links still work';
  end if;
  if not exists (
    select 1 from pg_proc p join pg_namespace ns on ns.oid = p.pronamespace
    where ns.nspname = 'public' and p.proname = 'invite_info' and p.prosecdef
  ) then
    raise exception 'invite_info() must stay security definer so the public invite page still works';
  end if;

  if exists (
    select 1 from pg_policies
    where schemaname = 'public' and tablename = 'business' and cmd = 'SELECT' and qual ilike '%can_feature%'
  ) then
    raise exception 'reading the business should not require a screen feature';
  end if;

  raise notice 'feature access checks passed';
end $$;
