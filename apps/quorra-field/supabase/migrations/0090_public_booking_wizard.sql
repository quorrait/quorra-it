-- Public customer booking wizard: per-service duration and upfront wording,
-- ZIP / screening / arrival-window fields stored on the job and lead, a
-- private upload bucket, and optional book_public_job arguments.
-- Additive and backward-compatible. Existing book_public_job callers keep
-- working because the new arguments have defaults.
-- Not applied from this repo. Run it in Supabase after 0089.
-- Then deploy book-view and book-create.

-- ---------- job types ----------
alter table public.job_types
  add column if not exists duration_minutes integer,
  add column if not exists booking_price_label text,
  add column if not exists booking_description text;

alter table public.job_types drop constraint if exists job_types_duration_minutes_ok;
alter table public.job_types add constraint job_types_duration_minutes_ok
  check (duration_minutes is null or (duration_minutes >= 15 and duration_minutes <= 720));

comment on column public.job_types.duration_minutes is
  'Visit length for this service on the public booking page. Null uses the business default visit length.';
comment on column public.job_types.booking_price_label is
  'Optional short upfront pill on the public service card, such as "$75 toward repair" or "Free estimate".';
comment on column public.job_types.booking_description is
  'Optional wording shown when the customer picks this service, before they pick a time.';

-- ---------- jobs and leads ----------
alter table public.jobs
  add column if not exists attachments jsonb not null default '[]'::jsonb,
  add column if not exists intake_answers jsonb not null default '[]'::jsonb,
  add column if not exists arrival_window_end timestamptz;

alter table public.leads
  add column if not exists attachments jsonb not null default '[]'::jsonb,
  add column if not exists intake_answers jsonb not null default '[]'::jsonb;

comment on column public.jobs.attachments is
  'Public booking uploads: [{ path, name, content_type, size }]. Files live in the private booking-uploads bucket at {owner_id}/{job_id}/...';
comment on column public.jobs.intake_answers is
  'Public booking answers: [{ id, question, answer }].';
comment on column public.jobs.arrival_window_end is
  'End of the customer''s chosen arrival window when arrival windows are enabled. Null for exact-time bookings.';
comment on column public.leads.attachments is
  'Public booking uploads copied from the booked job: [{ path, name, content_type, size }].';
comment on column public.leads.intake_answers is
  'Public booking answers copied from the booked job: [{ id, question, answer }].';

-- ---------- private booking uploads ----------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'booking-uploads',
  'booking-uploads',
  false,
  10485760,
  array['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'application/pdf']
)
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- Files live at {owner_id}/{job_id}/{uuid}-{safeName}. Owners, office, and
-- managers can read every upload on the account. A technician can read only
-- uploads for a job they can see. Public and anon users cannot list or read.
-- book-create uploads with the service role.
drop policy if exists "read booking uploads" on storage.objects;
create policy "read booking uploads"
  on storage.objects for select to authenticated
  using (
    bucket_id = 'booking-uploads'
    and public.safe_uuid((storage.foldername(name))[1]) = (select public.account_id())
    and public.can_see_job_id(public.safe_uuid((storage.foldername(name))[2]))
  );

-- ---------- book_public_job: keep the old signature working via defaults ----------
drop function if exists public.book_public_job(uuid, text, text, text, text, uuid, timestamptz, timestamptz, text);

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
    arrival_window_end, intake_answers, attachments
  )
  values (
    p_owner, cust, type_name, coalesce(p_address, ''), coalesce(p_notes, ''),
    'scheduled', p_start, visit_end, tech, p_job_type_id,
    p_arrival_window_end, answers, files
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

notify pgrst, 'reload schema';
