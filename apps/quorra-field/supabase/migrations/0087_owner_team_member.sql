-- The business owner is a team member so they show on Team, Assign tech, and Online booking.
-- Not applied from this repo. Run it in Supabase after 0086.
-- Then deploy signup-complete.
-- The owner row is not an extra login. Seat counts still use the owner plus account_members.
-- The owner row cannot be deleted, demoted, or invited as a second login.

alter table public.team_members
  add column if not exists account_owner boolean not null default false;

comment on column public.team_members.account_owner is
  'True for the business owner''s own team row. That row is created automatically and does not count as an extra login.';

create unique index if not exists team_members_one_account_owner
  on public.team_members (owner_id)
  where account_owner;

create or replace function public.owner_team_display_name(p_owner uuid)
returns text
language plpgsql
stable
security definer
set search_path = public, auth
as $$
declare
  meta_name text;
  mail text;
  local text;
begin
  select
    nullif(btrim(coalesce(u.raw_user_meta_data->>'name', '')), ''),
    lower(coalesce(u.email, ''))
  into meta_name, mail
  from auth.users u
  where u.id = p_owner;

  if meta_name is not null then
    return meta_name;
  end if;
  local := split_part(coalesce(mail, ''), '@', 1);
  local := btrim(regexp_replace(replace(replace(local, '.', ' '), '_', ' '), '\s+', ' ', 'g'));
  if local <> '' then
    return initcap(local);
  end if;
  return 'Owner';
end $$;

revoke all on function public.owner_team_display_name(uuid) from public, anon, authenticated;

create or replace function public.ensure_owner_team_member(p_owner uuid)
returns uuid
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  existing uuid;
  mail text;
  phone text;
  person text;
begin
  if p_owner is null then
    return null;
  end if;
  if not exists (select 1 from public.business b where b.owner_id = p_owner) then
    return null;
  end if;

  select tm.id into existing
  from public.team_members tm
  where tm.owner_id = p_owner and tm.account_owner
  limit 1;
  if existing is not null then
    return existing;
  end if;

  select lower(coalesce(u.email, '')), coalesce(b.phone, '')
    into mail, phone
  from public.business b
  left join auth.users u on u.id = b.owner_id
  where b.owner_id = p_owner;

  person := public.owner_team_display_name(p_owner);

  if mail <> '' then
    select tm.id into existing
    from public.team_members tm
    where tm.owner_id = p_owner and lower(btrim(tm.email)) = mail
    order by tm.created_at
    limit 1;
  end if;

  if existing is null then
    select tm.id into existing
    from public.team_members tm
    where tm.owner_id = p_owner and tm.role = 'Owner'
    order by tm.created_at
    limit 1;
  end if;

  -- The protect trigger lets this function mark the owner row. Client writes cannot.
  perform set_config('quorra.owner_team', '1', true);

  if existing is not null then
    update public.team_members
       set account_owner = true,
           role = 'Owner',
           active = true,
           email = case when btrim(email) = '' then coalesce(mail, '') else email end,
           name = case when btrim(name) = '' then person else name end
     where id = existing;
    return existing;
  end if;

  insert into public.team_members (owner_id, name, role, phone, email, hourly_cents, commission_pct, color, active, bookable, account_owner)
  values (p_owner, person, 'Owner', coalesce(phone, ''), coalesce(mail, ''), 0, 0, '#0f1720', true, null, true)
  returning id into existing;
  return existing;
end $$;

revoke all on function public.ensure_owner_team_member(uuid) from public, anon, authenticated;
grant execute on function public.ensure_owner_team_member(uuid) to service_role;

create or replace function public.ensure_my_owner_team_member()
returns uuid
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then
    raise exception 'Not signed in';
  end if;
  -- Staff logins belong to someone else's business. Only the account owner creates this row.
  if public.account_id() is distinct from auth.uid() then
    return null;
  end if;
  return public.ensure_owner_team_member(auth.uid());
end $$;

revoke all on function public.ensure_my_owner_team_member() from public, anon;
grant execute on function public.ensure_my_owner_team_member() to authenticated;

create or replace function public.business_ensure_owner_team()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.ensure_owner_team_member(new.owner_id);
  return new;
end $$;

revoke all on function public.business_ensure_owner_team() from public, anon, authenticated;

drop trigger if exists business_ensure_owner_team on public.business;
create trigger business_ensure_owner_team
  after insert on public.business
  for each row execute function public.business_ensure_owner_team();

create or replace function public.protect_account_owner_member()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'DELETE' then
    if old.account_owner then
      raise exception 'The account owner cannot be removed from the team';
    end if;
    return old;
  end if;

  if tg_op = 'INSERT' then
    if current_setting('quorra.owner_team', true) is distinct from '1' then
      new.account_owner := false;
    end if;
    return new;
  end if;

  if old.account_owner then
    new.account_owner := true;
    new.role := 'Owner';
    new.owner_id := old.owner_id;
  elsif current_setting('quorra.owner_team', true) is distinct from '1' then
    new.account_owner := false;
  end if;
  return new;
end $$;

revoke all on function public.protect_account_owner_member() from public, anon, authenticated;

drop trigger if exists team_members_protect_account_owner on public.team_members;
create trigger team_members_protect_account_owner
  before insert or update or delete on public.team_members
  for each row execute function public.protect_account_owner_member();

create or replace function public.block_account_owner_invite()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if exists (
    select 1 from public.team_members tm
    where tm.id = new.team_member_id and tm.account_owner
  ) then
    raise exception 'The account owner already has a login';
  end if;
  return new;
end $$;

revoke all on function public.block_account_owner_invite() from public, anon, authenticated;

drop trigger if exists invites_block_account_owner on public.invites;
create trigger invites_block_account_owner
  before insert or update of team_member_id, status on public.invites
  for each row execute function public.block_account_owner_invite();

-- Existing businesses, including ones with an empty team.
do $$
declare
  rec record;
begin
  for rec in select b.owner_id from public.business b
  loop
    perform public.ensure_owner_team_member(rec.owner_id);
  end loop;
end $$;
