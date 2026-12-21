-- Online booking, per-tech availability, job assignment on customer bookings,
-- estimate/invoice deposits, and Google Calendar write-back.
-- Not applied from this repo. Run it in Supabase after merge.
-- Then deploy the functions listed in the pull request.

-- ---------- booking settings ----------
alter table public.business
  add column if not exists online_booking jsonb not null default '{}'::jsonb,
  add column if not exists gcal_connected boolean not null default false,
  add column if not exists gcal_calendar_id text,
  add column if not exists gcal_calendar_name text;

comment on column public.business.online_booking is
  'Public booking page: {enabled, job_type_ids, member_ids, hours}. Empty job_type_ids means every active job type. Empty member_ids means every bookable team member.';

grant update (online_booking) on public.business to authenticated;

alter table public.team_members
  add column if not exists bookable boolean,
  add column if not exists hours jsonb;

comment on column public.team_members.bookable is
  'When true, customers can book this person. Null follows the role: Owner, Manager, and Technician are bookable.';
comment on column public.team_members.hours is
  'Optional weekly hours for this person. Null uses the booking hours, then the business hours.';

grant update (bookable, hours) on public.team_members to authenticated;

alter table public.jobs
  add column if not exists gcal_event_id text;

comment on column public.jobs.gcal_event_id is
  'Google Calendar event id written by the server. Clients do not set this.';

alter table public.estimates
  add column if not exists deposit_cents integer not null default 0;

alter table public.invoices
  add column if not exists deposit_cents integer not null default 0;

alter table public.estimates drop constraint if exists estimates_deposit_cents_ok;
alter table public.estimates add constraint estimates_deposit_cents_ok check (deposit_cents >= 0);
alter table public.invoices drop constraint if exists invoices_deposit_cents_ok;
alter table public.invoices add constraint invoices_deposit_cents_ok check (deposit_cents >= 0);

-- Tokens stay on the server. No client policy, same as qbo_connections.
create table if not exists public.gcal_connections (
  owner_id uuid primary key references auth.users (id) on delete cascade,
  access_token text not null,
  refresh_token text not null,
  expires_at timestamptz not null,
  google_email text not null default '',
  updated_at timestamptz not null default now()
);

alter table public.gcal_connections enable row level security;
revoke all on table public.gcal_connections from public, anon, authenticated;
grant select, insert, update, delete on table public.gcal_connections to service_role;

-- Keep Google connection flags on the server, like QuickBooks.
create or replace function public.guard_business_server_cols()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if current_user in ('authenticated', 'anon') then
    if tg_op = 'INSERT' then
      new.stripe_account_id := null;
      new.stripe_connected := false;
      new.terminal_location_id := null;
      new.qbo_connected := false;
      new.qbo_company := null;
      new.terms_accepted_at := null;
      new.terms_version := null;
      new.feature_overrides := '{}'::text[];
      new.membership_portal_config_id := null;
      new.gcal_connected := false;
      new.gcal_calendar_id := null;
      new.gcal_calendar_name := null;
    elsif new.stripe_account_id is distinct from old.stripe_account_id
       or new.stripe_connected is distinct from old.stripe_connected
       or new.terminal_location_id is distinct from old.terminal_location_id
       or new.qbo_connected is distinct from old.qbo_connected
       or new.qbo_company is distinct from old.qbo_company
       or new.calendar_token is distinct from old.calendar_token
       or new.terms_accepted_at is distinct from old.terms_accepted_at
       or new.terms_version is distinct from old.terms_version
       or new.feature_overrides is distinct from old.feature_overrides
       or new.membership_portal_config_id is distinct from old.membership_portal_config_id
       or new.gcal_connected is distinct from old.gcal_connected
       or new.gcal_calendar_id is distinct from old.gcal_calendar_id
       or new.gcal_calendar_name is distinct from old.gcal_calendar_name then
      raise exception 'This setting is managed by the server';
    end if;
  end if;
  return new;
end $$;

revoke execute on function public.guard_business_server_cols() from public, anon, authenticated;

create or replace function public.guard_job_gcal_event()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if current_user in ('authenticated', 'anon') then
    if tg_op = 'INSERT' then
      new.gcal_event_id := null;
    elsif new.gcal_event_id is distinct from old.gcal_event_id then
      raise exception 'This setting is managed by the server';
    end if;
  end if;
  return new;
end $$;

revoke all on function public.guard_job_gcal_event() from public, anon, authenticated;

drop trigger if exists jobs_gcal_event on public.jobs;
create trigger jobs_gcal_event
  before insert or update on public.jobs
  for each row execute function public.guard_job_gcal_event();

create or replace function public.disconnect_gcal()
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then raise exception 'Not signed in'; end if;
  delete from public.gcal_connections where owner_id = public.account_id();
  update public.business
     set gcal_connected = false, gcal_calendar_id = null, gcal_calendar_name = null
   where owner_id = public.account_id();
end $$;

revoke all on function public.disconnect_gcal() from public, anon;
grant execute on function public.disconnect_gcal() to authenticated;

-- Pick a free bookable tech for a window. Used by public booking and offered-slot claims.
create or replace function public.pick_bookable_tech(
  p_owner uuid,
  p_start timestamptz,
  p_end timestamptz,
  p_exclude_job uuid default null
) returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  buf int := 30;
  booking jsonb;
  hours jsonb;
  member_ids jsonb;
  rec record;
  free_names text[] := '{}';
  unassigned int := 0;
  best text := null;
  best_n int := 2147483647;
  n int;
  cand text;
  tz text := 'America/Los_Angeles';
  weekday int;
  start_min int;
  end_min int;
  dh jsonb;
  day_open boolean;
  day_start text;
  day_end text;
  close_min int;
begin
  select b.online_booking, b.hours into booking, hours from public.business b where b.owner_id = p_owner;
  if hours is not null and hours ? 'buffer_minutes' then
    begin buf := greatest(0, (hours->>'buffer_minutes')::int); exception when others then buf := 30; end;
  end if;
  if booking is not null and booking ? 'hours' and booking->'hours' ? 'buffer_minutes' then
    begin buf := greatest(0, (booking->'hours'->>'buffer_minutes')::int); exception when others then null; end;
  end if;
  if hours is not null and hours ? 'tz' then tz := coalesce(nullif(hours->>'tz', ''), tz); end if;
  if booking is not null and booking->'hours' ? 'tz' then tz := coalesce(nullif(booking->'hours'->>'tz', ''), tz); end if;

  weekday := extract(dow from (p_start at time zone tz))::int;
  start_min := (extract(hour from (p_start at time zone tz))::int * 60) + extract(minute from (p_start at time zone tz))::int;
  end_min := (extract(hour from (p_end at time zone tz))::int * 60) + extract(minute from (p_end at time zone tz))::int;
  if (p_end at time zone tz)::date <> (p_start at time zone tz)::date then
    end_min := end_min + 1440;
  end if;

  member_ids := coalesce(booking->'member_ids', '[]'::jsonb);

  select count(*) into unassigned
  from public.jobs j
  where j.owner_id = p_owner
    and j.status in ('scheduled', 'in_progress')
    and (p_exclude_job is null or j.id <> p_exclude_job)
    and coalesce(btrim(j.assigned_to), '') = ''
    and j.start_at < p_end + make_interval(mins => buf)
    and j.end_at > p_start - make_interval(mins => buf);

  for rec in
    select tm.id, tm.name, tm.role, tm.bookable, tm.hours
    from public.team_members tm
    where tm.owner_id = p_owner
      and tm.active
      and (
        case
          when jsonb_typeof(member_ids) = 'array' and jsonb_array_length(member_ids) > 0
            then member_ids ? tm.id::text
          when tm.bookable is true then true
          when tm.bookable is false then false
          else tm.role in ('Technician', 'Owner', 'Manager')
        end
      )
    order by tm.name
  loop
    dh := null;
    if rec.hours is not null and jsonb_typeof(rec.hours->'days') = 'array' and jsonb_array_length(rec.hours->'days') = 7 then
      dh := rec.hours->'days'->weekday;
    elsif booking is not null and jsonb_typeof(booking->'hours'->'days') = 'array' and jsonb_array_length(booking->'hours'->'days') = 7 then
      dh := booking->'hours'->'days'->weekday;
    elsif hours is not null and jsonb_typeof(hours->'days') = 'array' and jsonb_array_length(hours->'days') = 7 then
      dh := hours->'days'->weekday;
    end if;
    day_open := coalesce((dh->>'open')::boolean, weekday between 1 and 5);
    day_start := coalesce(dh->>'start', '08:00');
    day_end := coalesce(dh->>'end', '17:00');
    if not day_open then continue; end if;
    close_min := case when day_end = '23:59' then 1440 else (split_part(day_end, ':', 1)::int * 60 + split_part(day_end, ':', 2)::int) end;
    if start_min < (split_part(day_start, ':', 1)::int * 60 + split_part(day_start, ':', 2)::int) then continue; end if;
    if end_min > close_min then continue; end if;
    if exists (
      select 1 from public.jobs j
      where j.owner_id = p_owner
        and j.status in ('scheduled', 'in_progress')
        and (p_exclude_job is null or j.id <> p_exclude_job)
        and btrim(j.assigned_to) = rec.name
        and j.start_at < p_end + make_interval(mins => buf)
        and j.end_at > p_start - make_interval(mins => buf)
    ) then
      continue;
    end if;
    free_names := array_append(free_names, rec.name);
  end loop;

  if coalesce(array_length(free_names, 1), 0) <= unassigned then
    return null;
  end if;
  free_names := free_names[(unassigned + 1):array_length(free_names, 1)];

  foreach cand in array free_names loop
    select count(*) into n
    from public.jobs j
    where j.owner_id = p_owner
      and j.status in ('scheduled', 'in_progress')
      and btrim(j.assigned_to) = cand
      and (j.start_at at time zone tz)::date = (p_start at time zone tz)::date;
    if n < best_n or (n = best_n and (best is null or cand < best)) then
      best := cand;
      best_n := n;
    end if;
  end loop;
  return best;
end $$;

revoke all on function public.pick_bookable_tech(uuid, timestamptz, timestamptz, uuid) from public, anon, authenticated;
grant execute on function public.pick_bookable_tech(uuid, timestamptz, timestamptz, uuid) to service_role;

-- Books one offered window and assigns a free bookable tech.
create or replace function public.claim_offered_slot(
  p_estimate_id uuid,
  p_start timestamptz,
  p_end timestamptz,
  p_address text,
  p_description text
) returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  est public.estimates;
  job uuid;
  tech text;
begin
  select * into est from public.estimates where id = p_estimate_id for update;
  if not found then
    raise exception 'This quote link is not valid';
  end if;
  if est.status not in ('sent', 'approved') then
    raise exception 'This quote is not ready yet';
  end if;
  if est.job_id is not null then
    raise exception 'This visit was just booked. Please refresh.';
  end if;
  if p_end <= p_start or p_end - p_start > interval '12 hours' then
    raise exception 'Please pick one of the offered times.';
  end if;
  if p_start <= now() then
    raise exception 'That time has already passed.';
  end if;
  if not exists (
    select 1 from jsonb_array_elements(coalesce(est.offered_slots, '[]'::jsonb)) el
    where (el->>'start')::timestamptz = p_start
      and (el->>'end')::timestamptz = p_end
  ) then
    raise exception 'Please pick one of the offered times.';
  end if;
  if not public.plan_allows(est.owner_id, 'booking') then
    raise exception 'Online booking is on the Essentials plan.';
  end if;

  perform pg_advisory_xact_lock(hashtext('offered-slot'), hashtext(est.owner_id::text));

  tech := public.pick_bookable_tech(est.owner_id, p_start, p_end, null);
  if tech is null then
    raise exception 'Sorry, that time was just taken. Please pick another.';
  end if;

  insert into public.jobs (owner_id, customer_id, title, address, description, status, start_at, end_at, assigned_to)
  values (
    est.owner_id,
    est.customer_id,
    est.title,
    coalesce(p_address, ''),
    coalesce(p_description, ''),
    'scheduled',
    p_start,
    p_end,
    tech
  )
  returning id into job;

  update public.estimates
     set job_id = job,
         status = 'approved',
         accepted_at = coalesce(accepted_at, now())
   where id = est.id
     and job_id is null;

  if not found then
    delete from public.jobs where id = job;
    raise exception 'This visit was just booked. Please refresh.';
  end if;

  return job;
end $$;

revoke all on function public.claim_offered_slot(uuid, timestamptz, timestamptz, text, text) from public, anon, authenticated;
grant execute on function public.claim_offered_slot(uuid, timestamptz, timestamptz, text, text) to service_role;

-- Public booking: create or match the customer, then a scheduled job assigned to a free bookable tech.
create or replace function public.book_public_job(
  p_owner uuid,
  p_name text,
  p_phone text,
  p_email text,
  p_address text,
  p_job_type_id uuid,
  p_start timestamptz,
  p_end timestamptz,
  p_notes text
) returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  booking jsonb;
  type_name text;
  type_ok boolean := false;
  ids jsonb;
  cust uuid;
  job uuid;
  tech text;
  digits text;
begin
  if p_end <= p_start then
    raise exception 'Please pick a time.';
  end if;
  if p_start <= now() then
    raise exception 'That time has already passed.';
  end if;
  if not public.plan_allows(p_owner, 'booking') then
    raise exception 'Online booking is on the Essentials plan.';
  end if;

  select b.online_booking into booking from public.business b where b.owner_id = p_owner;
  if booking is null or coalesce((booking->>'enabled')::boolean, false) is not true then
    raise exception 'Online booking is not turned on.';
  end if;

  ids := coalesce(booking->'job_type_ids', '[]'::jsonb);
  select t.name into type_name
  from public.job_types t
  where t.id = p_job_type_id and t.owner_id = p_owner and t.active;
  if type_name is null then
    raise exception 'Please pick a service.';
  end if;
  if jsonb_typeof(ids) = 'array' and jsonb_array_length(ids) > 0 then
    type_ok := ids ? p_job_type_id::text;
    if not type_ok then raise exception 'Please pick a service.'; end if;
  end if;

  perform pg_advisory_xact_lock(hashtext('public-book'), hashtext(p_owner::text));

  tech := public.pick_bookable_tech(p_owner, p_start, p_end, null);
  if tech is null then
    raise exception 'Sorry, that time was just taken. Please pick another.';
  end if;

  digits := right(regexp_replace(coalesce(p_phone, ''), '\D', '', 'g'), 10);
  select c.id into cust
  from public.customers c
  where c.owner_id = p_owner
    and (
      (digits <> '' and length(digits) >= 7 and right(regexp_replace(coalesce(c.phone, ''), '\D', '', 'g'), 10) = digits)
      or (coalesce(p_email, '') <> '' and lower(c.email) = lower(p_email))
    )
  order by c.created_at
  limit 1;

  if cust is null then
    insert into public.customers (owner_id, name, phone, email, address, notes)
    values (p_owner, btrim(p_name), coalesce(p_phone, ''), coalesce(p_email, ''), coalesce(p_address, ''), '')
    returning id into cust;
  end if;

  insert into public.jobs (owner_id, customer_id, title, address, description, status, start_at, end_at, assigned_to, job_type_id)
  values (
    p_owner, cust, type_name, coalesce(p_address, ''), coalesce(p_notes, ''),
    'scheduled', p_start, p_end, tech, p_job_type_id
  )
  returning id into job;

  insert into public.leads (owner_id, name, phone, email, address, source, service, value_cents, stage, notes, customer_id, job_id)
  values (
    p_owner, btrim(p_name), coalesce(p_phone, ''), coalesce(p_email, ''), coalesce(p_address, ''),
    'Online booking', type_name, 0, 'work_order', coalesce(p_notes, ''), cust, job
  );

  return job;
end $$;

revoke all on function public.book_public_job(uuid, text, text, text, text, uuid, timestamptz, timestamptz, text) from public, anon, authenticated;
grant execute on function public.book_public_job(uuid, text, text, text, text, uuid, timestamptz, timestamptz, text) to service_role;

notify pgrst, 'reload schema';
