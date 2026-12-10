-- Optional times offered when a quote is sent. The customer picks one on the quote page.
-- Picking one books the job through claim_offered_slot (same calendar result as self-booking).
-- Empty offered_slots keeps today's "pick any open time" behavior.
-- booking is already an Essentials feature in plan_allows (0070). This does not change plan_allows.
-- Not applied from this repo. Run it in Supabase before redeploying quote-view, quote-respond, and send-document.

alter table public.estimates
  add column if not exists offered_slots jsonb not null default '[]'::jsonb;

alter table public.estimates
  add column if not exists schedule_note text not null default '';

comment on column public.estimates.offered_slots is
  'Up to 5 visit windows the customer may pick, as [{start,end}] ISO timestamps. Empty means they can pick any open time.';

comment on column public.estimates.schedule_note is
  'Note from the customer when none of the offered times work.';

create or replace function public.offered_slots_ok(p jsonb) returns boolean
language plpgsql
stable
set search_path = public
as $$
declare
  el jsonb;
  s timestamptz;
  e timestamptz;
  n int := 0;
begin
  if p is null or jsonb_typeof(p) <> 'array' then
    return false;
  end if;
  if jsonb_array_length(p) > 5 then
    return false;
  end if;
  for el in select value from jsonb_array_elements(p)
  loop
    n := n + 1;
    if jsonb_typeof(el) <> 'object' then
      return false;
    end if;
    if jsonb_typeof(el->'start') <> 'string' or jsonb_typeof(el->'end') <> 'string' then
      return false;
    end if;
    begin
      s := (el->>'start')::timestamptz;
      e := (el->>'end')::timestamptz;
    exception when others then
      return false;
    end;
    if e <= s or e - s > interval '12 hours' then
      return false;
    end if;
  end loop;
  return true;
end $$;

alter table public.estimates
  drop constraint if exists estimates_offered_slots_ok;

alter table public.estimates
  add constraint estimates_offered_slots_ok check (public.offered_slots_ok(offered_slots));

alter table public.estimates
  drop constraint if exists estimates_schedule_note_len;

alter table public.estimates
  add constraint estimates_schedule_note_len check (char_length(schedule_note) <= 500);

-- Writing a non-empty offer requires Essentials (booking). Clearing the list, or leaving it unchanged, does not.
create or replace function public.guard_estimate_offer() returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.offered_slots is null then
    new.offered_slots := '[]'::jsonb;
  end if;
  if tg_op = 'UPDATE' and new.offered_slots is not distinct from old.offered_slots then
    return new;
  end if;
  if jsonb_typeof(new.offered_slots) <> 'array' or jsonb_array_length(new.offered_slots) = 0 then
    return new;
  end if;
  if not public.plan_allows(new.owner_id, 'booking') then
    raise exception 'Online booking is on the Essentials plan.';
  end if;
  return new;
end $$;

revoke all on function public.guard_estimate_offer() from public, anon, authenticated;

drop trigger if exists estimates_offer_slots on public.estimates;
create trigger estimates_offer_slots
  before insert or update of offered_slots on public.estimates
  for each row execute function public.guard_estimate_offer();

-- Books one offered window. Locks the business so two customers cannot take the same window.
-- Overlap uses the same buffer and technician capacity as availableSlots() in schedule.ts.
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
  biz_hours jsonb;
  buf int := 30;
  cap int := 1;
  n int := 0;
  job uuid;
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

  select b.hours into biz_hours from public.business b where b.owner_id = est.owner_id;
  if biz_hours is not null and biz_hours ? 'buffer_minutes' then
    begin
      buf := greatest(0, (biz_hours->>'buffer_minutes')::int);
    exception when others then
      buf := 30;
    end;
  end if;

  select greatest(1, count(*)) into cap
  from public.team_members
  where owner_id = est.owner_id and active and role = 'Technician';

  select count(*) into n
  from public.jobs j
  where j.owner_id = est.owner_id
    and j.status in ('scheduled', 'in_progress')
    and j.start_at < p_end + make_interval(mins => buf)
    and j.end_at > p_start - make_interval(mins => buf);

  if n >= cap then
    raise exception 'Sorry, that time was just taken. Please pick another.';
  end if;

  insert into public.jobs (owner_id, customer_id, title, address, description, status, start_at, end_at)
  values (
    est.owner_id,
    est.customer_id,
    est.title,
    coalesce(p_address, ''),
    coalesce(p_description, ''),
    'scheduled',
    p_start,
    p_end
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
