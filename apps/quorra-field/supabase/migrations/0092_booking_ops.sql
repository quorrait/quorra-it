-- Booking operations: pending review on public bookings, first-come claiming,
-- and nullable claim / review columns. Additive and backward-compatible.
-- Businesses that never set the new online_booking keys keep the old alert path.
-- Not applied from this repo. Run it in Supabase after 0091.
-- Then deploy book-create, lead-intake, booking-action, job-reschedule, and send-reminders.

-- ---------- jobs ----------
alter table public.jobs
  add column if not exists booking_review_status text,
  add column if not exists booking_reviewed_by uuid,
  add column if not exists booking_reviewed_at timestamptz,
  add column if not exists claimed_by uuid,
  add column if not exists claimed_by_name text,
  add column if not exists claimed_at timestamptz;

alter table public.jobs drop constraint if exists jobs_booking_review_status_ok;
alter table public.jobs add constraint jobs_booking_review_status_ok
  check (booking_review_status is null or booking_review_status in ('pending', 'approved', 'declined'));

comment on column public.jobs.booking_review_status is
  'Online booking review: pending, approved, or declined. Null for jobs that were not booked online.';
comment on column public.jobs.booking_reviewed_by is
  'auth.users id of the person who approved or declined this online booking.';
comment on column public.jobs.booking_reviewed_at is
  'When this online booking was approved or declined.';
comment on column public.jobs.claimed_by is
  'auth.users id of the first person who claimed this booking or its linked lead.';
comment on column public.jobs.claimed_by_name is
  'Display name of the first person who claimed this booking.';
comment on column public.jobs.claimed_at is
  'When this booking was first claimed.';

create index if not exists jobs_booking_review_pending_idx
  on public.jobs (owner_id, booking_review_status)
  where booking_review_status = 'pending';

-- ---------- leads ----------
alter table public.leads
  add column if not exists claimed_by uuid,
  add column if not exists claimed_by_name text,
  add column if not exists claimed_at timestamptz;

comment on column public.leads.claimed_by is
  'auth.users id of the first person who claimed this lead or its linked job.';
comment on column public.leads.claimed_by_name is
  'Display name of the first person who claimed this lead.';
comment on column public.leads.claimed_at is
  'When this lead was first claimed.';

-- ---------- book_public_job: hold the slot, mark the booking pending review ----------
create or replace function public.book_public_job(
  p_owner uuid,
  p_name text,
  p_phone text,
  p_email text,
  p_address text,
  p_job_type_id uuid,
  p_start timestamptz,
  p_end timestamptz,
  p_notes text,
  p_duration_minutes integer default null,
  p_daily_limit integer default null,
  p_arrival_window_end timestamptz default null,
  p_intake_answers jsonb default '[]'::jsonb,
  p_attachments jsonb default '[]'::jsonb
) returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  booking jsonb;
  hours jsonb;
  type_name text;
  type_ok boolean := false;
  ids jsonb;
  cust uuid;
  job uuid;
  tech text;
  digits text;
  visit_end timestamptz;
  tz text := 'America/Los_Angeles';
  booked int := 0;
  answers jsonb;
  files jsonb;
begin
  visit_end := p_end;
  if p_duration_minutes is not null then
    if p_duration_minutes < 15 or p_duration_minutes > 720 then
      raise exception 'Please pick a time.';
    end if;
    visit_end := p_start + make_interval(mins => p_duration_minutes);
  end if;

  if visit_end <= p_start then
    raise exception 'Please pick a time.';
  end if;
  if visit_end - p_start > interval '12 hours' then
    raise exception 'Please pick a time.';
  end if;
  if p_start <= now() then
    raise exception 'That time has already passed.';
  end if;
  if p_arrival_window_end is not null and p_arrival_window_end <= p_start then
    raise exception 'Please pick a time.';
  end if;
  if not public.plan_allows(p_owner, 'booking') then
    raise exception 'Online booking is on the Essentials plan.';
  end if;

  select b.online_booking, b.hours into booking, hours from public.business b where b.owner_id = p_owner;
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

  answers := case when jsonb_typeof(p_intake_answers) = 'array' then p_intake_answers else '[]'::jsonb end;
  files := case when jsonb_typeof(p_attachments) = 'array' then p_attachments else '[]'::jsonb end;
  if jsonb_array_length(files) > 3 then
    raise exception 'Please attach up to 3 files.';
  end if;

  perform pg_advisory_xact_lock(hashtext('public-book'), hashtext(p_owner::text));

  if hours is not null and hours ? 'tz' then tz := coalesce(nullif(hours->>'tz', ''), tz); end if;
  if booking is not null and booking->'hours' ? 'tz' then tz := coalesce(nullif(booking->'hours'->>'tz', ''), tz); end if;

  if p_daily_limit is not null and p_daily_limit >= 0 then
    select count(*) into booked
    from public.jobs j
    where j.owner_id = p_owner
      and j.status in ('scheduled', 'in_progress')
      and (j.start_at at time zone tz)::date = (p_start at time zone tz)::date
      and exists (
        select 1 from public.leads l
        where l.job_id = j.id
          and l.owner_id = p_owner
          and l.source = 'Online booking'
      );
    if booked >= p_daily_limit then
      raise exception 'daily_limit_reached';
    end if;
  end if;

  tech := public.pick_bookable_tech(p_owner, p_start, visit_end, null);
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

  insert into public.jobs (
    owner_id, customer_id, title, address, description, status, start_at, end_at, assigned_to, job_type_id,
    arrival_window_end, intake_answers, attachments, booking_review_status
  )
  values (
    p_owner, cust, type_name, coalesce(p_address, ''), coalesce(p_notes, ''),
    'scheduled', p_start, visit_end, tech, p_job_type_id,
    p_arrival_window_end, answers, files, 'pending'
  )
  returning id into job;

  insert into public.leads (
    owner_id, name, phone, email, address, source, service, value_cents, stage, notes, customer_id, job_id,
    intake_answers, attachments
  )
  values (
    p_owner, btrim(p_name), coalesce(p_phone, ''), coalesce(p_email, ''), coalesce(p_address, ''),
    'Online booking', type_name, 0, 'work_order', coalesce(p_notes, ''), cust, job,
    answers, files
  );

  return job;
end $$;

revoke all on function public.book_public_job(uuid, text, text, text, text, uuid, timestamptz, timestamptz, text, integer, integer, timestamptz, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.book_public_job(uuid, text, text, text, text, uuid, timestamptz, timestamptz, text, integer, integer, timestamptz, jsonb, jsonb) to service_role;

-- ---------- protect review and claim columns from direct client writes ----------
create or replace function public.protect_booking_ops_columns()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if auth.role() = 'service_role' then
    return new;
  end if;
  if current_setting('app.allow_booking_ops', true) = '1' then
    return new;
  end if;
  if tg_table_name = 'jobs' then
    if new.booking_review_status is distinct from old.booking_review_status
       or new.booking_reviewed_by is distinct from old.booking_reviewed_by
       or new.booking_reviewed_at is distinct from old.booking_reviewed_at
       or new.claimed_by is distinct from old.claimed_by
       or new.claimed_by_name is distinct from old.claimed_by_name
       or new.claimed_at is distinct from old.claimed_at then
      raise exception 'Booking review and claim fields can only be changed by the booking actions.';
    end if;
  elsif tg_table_name = 'leads' then
    if new.claimed_by is distinct from old.claimed_by
       or new.claimed_by_name is distinct from old.claimed_by_name
       or new.claimed_at is distinct from old.claimed_at then
      raise exception 'Booking review and claim fields can only be changed by the booking actions.';
    end if;
  end if;
  return new;
end $$;

drop trigger if exists jobs_protect_booking_ops on public.jobs;
create trigger jobs_protect_booking_ops
  before update on public.jobs
  for each row execute function public.protect_booking_ops_columns();

drop trigger if exists leads_protect_booking_ops on public.leads;
create trigger leads_protect_booking_ops
  before update on public.leads
  for each row execute function public.protect_booking_ops_columns();

-- ---------- first-come claim ----------
create or replace function public.claim_booking_or_lead(
  p_job_id uuid default null,
  p_lead_id uuid default null
) returns jsonb
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  owner uuid;
  uid uuid;
  claimer_name text;
  job_row public.jobs%rowtype;
  lead_row public.leads%rowtype;
  tech_role text;
  job_id uuid;
  lead_id uuid;
  now_ts timestamptz := now();
  already boolean := false;
  out_by uuid;
  out_name text;
  out_at timestamptz;
begin
  uid := auth.uid();
  if uid is null then
    raise exception 'Not signed in';
  end if;
  owner := public.account_id();
  if owner is null then
    raise exception 'Not signed in';
  end if;
  if p_job_id is null and p_lead_id is null then
    raise exception 'Pick a booking or a lead.';
  end if;

  perform set_config('app.allow_booking_ops', '1', true);

  select tm.name, tm.role into claimer_name, tech_role
  from public.team_members tm
  where tm.owner_id = owner
    and (
      (tm.account_owner and uid = owner)
      or tm.id = (
        select am.team_member_id from public.account_members am
        where am.user_id = uid and am.owner_id = owner
        limit 1
      )
    )
  order by tm.account_owner desc
  limit 1;

  if claimer_name is null or btrim(claimer_name) = '' then
    if uid = owner then
      claimer_name := 'Owner';
    else
      select coalesce(nullif(btrim(u.raw_user_meta_data->>'name'), ''), split_part(coalesce(u.email, ''), '@', 1), 'Team')
        into claimer_name
      from auth.users u
      where u.id = uid;
    end if;
  end if;
  claimer_name := coalesce(nullif(btrim(claimer_name), ''), 'Team');

  -- Resolve the linked pair before taking locks, then always lock jobs before leads.
  job_id := p_job_id;
  lead_id := p_lead_id;
  if lead_id is not null then
    select l.job_id into job_id
    from public.leads l
    where l.id = lead_id and l.owner_id = owner;
    if not found then
      raise exception 'Lead not found';
    end if;
    if p_job_id is not null and job_id is distinct from p_job_id then
      raise exception 'That lead is not linked to this booking.';
    end if;
    if p_job_id is null then
      job_id := (select l.job_id from public.leads l where l.id = lead_id and l.owner_id = owner);
    end if;
  elsif job_id is not null then
    select l.id into lead_id
    from public.leads l
    where l.job_id = job_id and l.owner_id = owner
    order by l.created_at
    limit 1;
  end if;

  if job_id is not null then
    select * into job_row from public.jobs j where j.id = job_id and j.owner_id = owner for update;
    if not found then
      raise exception 'Job not found';
    end if;
  end if;

  if lead_id is not null then
    select * into lead_row from public.leads l where l.id = lead_id and l.owner_id = owner for update;
    if not found then
      raise exception 'Lead not found';
    end if;
    if job_row.id is not null and lead_row.job_id is distinct from job_row.id then
      raise exception 'That lead is not linked to this booking.';
    end if;
  end if;

  if tech_role = 'Technician' then
    if job_row.id is null then
      raise exception 'Job not found';
    end if;
    if btrim(coalesce(job_row.assigned_to, '')) <> btrim(coalesce(claimer_name, '')) then
      raise exception 'Job not found';
    end if;
  end if;

  if job_row.id is not null and job_row.claimed_by is not null then
    already := true;
    out_by := job_row.claimed_by;
    out_name := job_row.claimed_by_name;
    out_at := job_row.claimed_at;
  elsif lead_row.id is not null and lead_row.claimed_by is not null then
    already := true;
    out_by := lead_row.claimed_by;
    out_name := lead_row.claimed_by_name;
    out_at := lead_row.claimed_at;
  end if;

  if not already then
    if job_row.id is not null then
      update public.jobs
         set claimed_by = uid,
             claimed_by_name = claimer_name,
             claimed_at = now_ts
       where id = job_row.id
         and owner_id = owner
         and claimed_by is null;
    end if;
    if lead_row.id is not null then
      update public.leads
         set claimed_by = uid,
             claimed_by_name = claimer_name,
             claimed_at = now_ts
       where id = lead_row.id
         and owner_id = owner
         and claimed_by is null;
    end if;
    if job_row.id is not null then
      select claimed_by, claimed_by_name, claimed_at into out_by, out_name, out_at
      from public.jobs where id = job_row.id;
    elsif lead_row.id is not null then
      select claimed_by, claimed_by_name, claimed_at into out_by, out_name, out_at
      from public.leads where id = lead_row.id;
    end if;
  else
    if job_row.id is not null and job_row.claimed_by is null then
      update public.jobs
         set claimed_by = out_by, claimed_by_name = out_name, claimed_at = out_at
       where id = job_row.id and claimed_by is null;
    end if;
    if lead_row.id is not null and lead_row.claimed_by is null then
      update public.leads
         set claimed_by = out_by, claimed_by_name = out_name, claimed_at = out_at
       where id = lead_row.id and claimed_by is null;
    end if;
  end if;

  return jsonb_build_object(
    'claimed', out_by is not null,
    'claimed_by', out_by,
    'claimed_by_name', out_name,
    'claimed_at', out_at
  );
end $$;

revoke all on function public.claim_booking_or_lead(uuid, uuid) from public, anon;
grant execute on function public.claim_booking_or_lead(uuid, uuid) to authenticated;
revoke all on function public.protect_booking_ops_columns() from public, anon, authenticated;

notify pgrst, 'reload schema';
