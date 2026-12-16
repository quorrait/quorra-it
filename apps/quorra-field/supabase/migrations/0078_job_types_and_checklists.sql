-- Job types, visit checklists, and the end-of-job questions.
-- Not applied from this repo. Run it in Supabase after merge.
-- Then deploy create-checkout, portal-pay, and terminal-payment-intent.
-- Nothing is inserted into a real account. The example checklist lives in the app
-- and is copied only when a contractor taps Import.

-- End of every job: Report Card left? and Care Plan offered?
-- On by default. Required is off until the business turns that on.
alter table public.business
  add column if not exists visit_closeout_enabled boolean not null default true,
  add column if not exists visit_closeout_required boolean not null default false;

comment on column public.business.visit_closeout_enabled is
  'When true, completing a job asks Report Card left and Care Plan offered.';
comment on column public.business.visit_closeout_required is
  'When true, and the questions are on, both answers are required to complete a job.';

grant update (visit_closeout_enabled, visit_closeout_required) on public.business to authenticated;

-- Contractor-defined job types. Existing jobs keep a null type.
create table public.job_types (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default public.account_id() references auth.users (id) on delete cascade,
  name text not null,
  active boolean not null default true,
  sort_order int not null default 0,
  doc_template_id uuid references public.doc_templates (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint job_types_name_len check (char_length(btrim(name)) between 1 and 80)
);

comment on table public.job_types is
  'A kind of job this business schedules, such as Care Plan - Yearly Visit. Optional link to a job doc template.';

create unique index job_types_owner_name_uidx on public.job_types (owner_id, lower(btrim(name)));
create index job_types_owner_id_idx on public.job_types (owner_id);
create index job_types_doc_template_id_idx on public.job_types (doc_template_id);

alter table public.jobs
  add column if not exists job_type_id uuid references public.job_types (id) on delete set null,
  add column if not exists report_card_left boolean,
  add column if not exists care_plan_offered boolean;

comment on column public.jobs.job_type_id is 'Optional. Null on jobs created before job types, and on jobs with no type picked.';
comment on column public.jobs.report_card_left is 'End-of-job answer. Null until someone answers.';
comment on column public.jobs.care_plan_offered is 'End-of-job answer. Null until someone answers.';

create index jobs_job_type_id_idx on public.jobs (job_type_id);

-- One checklist template per job type.
create table public.checklist_templates (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default public.account_id() references auth.users (id) on delete cascade,
  job_type_id uuid not null unique references public.job_types (id) on delete cascade,
  name text not null,
  required boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint checklist_templates_name_len check (char_length(btrim(name)) between 1 and 80)
);

comment on table public.checklist_templates is
  'The visit checklist for one job type. required blocks complete, invoice, and payment until it is submitted.';

create index checklist_templates_owner_id_idx on public.checklist_templates (owner_id);

create table public.checklist_template_items (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default public.account_id() references auth.users (id) on delete cascade,
  template_id uuid not null references public.checklist_templates (id) on delete cascade,
  label text not null,
  section text not null default '',
  sort_order int not null default 0,
  kind text not null check (kind in ('choice', 'number')),
  unit text not null default '',
  attention_above numeric,
  guidance_above numeric,
  guidance_text text not null default '',
  created_at timestamptz not null default now(),
  constraint checklist_template_items_label_len check (char_length(btrim(label)) between 1 and 120),
  constraint checklist_template_items_section_len check (char_length(section) <= 80),
  constraint checklist_template_items_unit check (kind = 'choice' or char_length(btrim(unit)) between 1 and 20),
  constraint checklist_template_items_guidance_len check (char_length(guidance_text) <= 240)
);

comment on column public.checklist_template_items.attention_above is
  'Number items only. A value over this is recorded as Checked - Needs attention.';
comment on column public.checklist_template_items.guidance_above is
  'Number items only. A value over this shows guidance_text. It does not change the result.';

create index checklist_template_items_template_id_idx on public.checklist_template_items (template_id, sort_order);
create index checklist_template_items_owner_id_idx on public.checklist_template_items (owner_id);

-- One filled-in checklist per job. Copied from the template so later edits do not rewrite a visit that already has answers.
create table public.job_checklists (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id) on delete cascade,
  job_id uuid not null unique references public.jobs (id) on delete cascade,
  template_id uuid references public.checklist_templates (id) on delete set null,
  required boolean not null default true,
  item_count int not null default 0 check (item_count >= 0),
  status text not null default 'open' check (status in ('open', 'submitted')),
  submitted_at timestamptz,
  submitted_by uuid references auth.users (id) on delete set null,
  submitted_name text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table public.job_checklists is
  'The checklist on one job. Submitted locks it. An owner or manager can reopen it.';

create index job_checklists_owner_id_idx on public.job_checklists (owner_id);
create index job_checklists_template_id_idx on public.job_checklists (template_id);
create index job_checklists_submitted_by_idx on public.job_checklists (submitted_by);

create table public.job_checklist_items (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id) on delete cascade,
  checklist_id uuid not null references public.job_checklists (id) on delete cascade,
  template_item_id uuid references public.checklist_template_items (id) on delete set null,
  label text not null,
  section text not null default '',
  sort_order int not null default 0,
  kind text not null check (kind in ('choice', 'number')),
  unit text not null default '',
  attention_above numeric,
  guidance_above numeric,
  guidance_text text not null default '',
  result text check (result is null or result in (
    'Checked - Good',
    'Checked - Good (with note)',
    'Checked - Needs attention',
    'N/A - not accessible'
  )),
  number_value numeric,
  note text not null default '',
  updated_at timestamptz not null default now(),
  constraint job_checklist_items_label_len check (char_length(btrim(label)) between 1 and 120),
  constraint job_checklist_items_note_len check (char_length(note) <= 2000)
);

create index job_checklist_items_checklist_id_idx on public.job_checklist_items (checklist_id, sort_order);
create index job_checklist_items_owner_id_idx on public.job_checklist_items (owner_id);
create index job_checklist_items_template_item_id_idx on public.job_checklist_items (template_item_id);

create table public.job_checklist_photos (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id) on delete cascade,
  item_id uuid not null references public.job_checklist_items (id) on delete cascade,
  storage_path text not null,
  created_at timestamptz not null default now(),
  constraint job_checklist_photos_path check (
    storage_path = lower(owner_id::text) || '/' || lower(item_id::text) || '/' || lower(id::text) || '.jpg'
  )
);

comment on table public.job_checklist_photos is
  'Photo for one checklist item. File is {owner_id}/{item_id}/{photo_id}.jpg in the private job-photos bucket.';

create index job_checklist_photos_item_id_idx on public.job_checklist_photos (item_id);
create index job_checklist_photos_owner_id_idx on public.job_checklist_photos (owner_id);

insert into storage.buckets (id, name, public, file_size_limit)
values ('job-photos', 'job-photos', false, 5242880)
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit;

-- ---------- helpers ----------

create or replace function public.touch_updated_at()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.updated_at := now();
  return new;
end $$;

revoke all on function public.touch_updated_at() from public, anon;
grant execute on function public.touch_updated_at() to authenticated;

create trigger job_types_touch before update on public.job_types
  for each row execute function public.touch_updated_at();
create trigger checklist_templates_touch before update on public.checklist_templates
  for each row execute function public.touch_updated_at();
create trigger job_checklists_touch before update on public.job_checklists
  for each row execute function public.touch_updated_at();

-- Same sentence the app shows. Keep it identical to CHECKLIST_BLOCK_MESSAGE in src/lib/checklist.ts.
create or replace function public.job_checklist_block_reason(p_job_id uuid)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  j public.jobs;
  c public.job_checklists;
  tpl public.checklist_templates;
  n int;
begin
  if p_job_id is null then return null; end if;
  -- A signed-in person only hears about their own jobs. Service role (no user) may check any job.
  if auth.uid() is not null and not exists (
    select 1 from public.jobs owned
    where owned.id = p_job_id and owned.owner_id = public.account_id()
  ) then
    return null;
  end if;

  select * into j from public.jobs where id = p_job_id;
  if not found or j.status = 'canceled' then return null; end if;

  select * into c from public.job_checklists where job_id = j.id;
  if found then
    if c.required and c.status <> 'submitted' and c.item_count > 0 then
      return 'Finish the visit checklist before completing this job, creating an invoice, or taking payment.';
    end if;
    return null;
  end if;

  if j.status = 'completed' or j.job_type_id is null then return null; end if;
  select * into tpl from public.checklist_templates where job_type_id = j.job_type_id;
  if not found or not tpl.required then return null; end if;
  select count(*) into n from public.checklist_template_items where template_id = tpl.id;
  if n > 0 then
    return 'Finish the visit checklist before completing this job, creating an invoice, or taking payment.';
  end if;
  return null;
end $$;

revoke all on function public.job_checklist_block_reason(uuid) from public, anon;
grant execute on function public.job_checklist_block_reason(uuid) to authenticated, service_role;

-- Copy the template onto the job. Untouched visits pick up template edits.
-- A visit that already has an answer, a note, a number, or a photo is left as it was.
create or replace function public.sync_job_checklist(p_job_id uuid, p_refresh boolean default false)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  j public.jobs;
  tpl public.checklist_templates;
  existing public.job_checklists;
  dirty boolean;
  new_id uuid;
  n int;
begin
  select * into j from public.jobs where id = p_job_id;
  if not found then return null; end if;
  select * into existing from public.job_checklists where job_id = j.id;

  if j.status in ('completed', 'canceled') then
    return existing.id;
  end if;

  if j.job_type_id is null then
    return existing.id;
  end if;

  select * into tpl from public.checklist_templates where job_type_id = j.job_type_id;

  if existing.id is not null then
    if existing.status = 'submitted' then return existing.id; end if;
    select exists (
      select 1 from public.job_checklist_items i
      where i.checklist_id = existing.id
        and (
          i.result is not null
          or btrim(i.note) <> ''
          or i.number_value is not null
          or exists (select 1 from public.job_checklist_photos p where p.item_id = i.id)
        )
    ) into dirty;
    if dirty or tpl.id is null then
      if tpl.id is not null and existing.template_id is not distinct from tpl.id and existing.required is distinct from tpl.required then
        update public.job_checklists set required = tpl.required where id = existing.id;
      end if;
      return existing.id;
    end if;
    if existing.template_id is not distinct from tpl.id and not p_refresh then
      if existing.required is distinct from tpl.required then
        update public.job_checklists set required = tpl.required where id = existing.id;
      end if;
      return existing.id;
    end if;
    delete from public.job_checklists where id = existing.id;
  end if;

  if tpl.id is null then return null; end if;

  select count(*) into n from public.checklist_template_items where template_id = tpl.id;
  insert into public.job_checklists (owner_id, job_id, template_id, required, item_count, status)
  values (j.owner_id, j.id, tpl.id, tpl.required, n, 'open')
  returning id into new_id;

  insert into public.job_checklist_items (
    owner_id, checklist_id, template_item_id, label, section, sort_order, kind,
    unit, attention_above, guidance_above, guidance_text
  )
  select j.owner_id, new_id, i.id, i.label, i.section, i.sort_order, i.kind,
         i.unit, i.attention_above, i.guidance_above, i.guidance_text
  from public.checklist_template_items i
  where i.template_id = tpl.id;

  return new_id;
end $$;

revoke all on function public.sync_job_checklist(uuid, boolean) from public, anon, authenticated;
grant execute on function public.sync_job_checklist(uuid, boolean) to service_role;

create or replace function public.ensure_job_checklist(p_job_id uuid)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then raise exception 'Not signed in'; end if;
  if not public.billing_ok() then raise exception 'subscription required'; end if;
  if not public.can_any(array['jobs', 'calendar']) then
    raise exception 'You cannot open this checklist';
  end if;
  if not exists (select 1 from public.jobs j where j.id = p_job_id and j.owner_id = public.account_id()) then
    raise exception 'job not found';
  end if;
  -- false: create the checklist if this job does not have one yet.
  -- Template edits refresh untouched visits from checklist_template_item_resync.
  return public.sync_job_checklist(p_job_id, false);
end $$;

revoke all on function public.ensure_job_checklist(uuid) from public, anon;
grant execute on function public.ensure_job_checklist(uuid) to authenticated;

create or replace function public.jobs_apply_type_and_gate()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  reason text;
  ask_on boolean;
  ask_required boolean;
begin
  if new.job_type_id is not null and not exists (
    select 1 from public.job_types t where t.id = new.job_type_id and t.owner_id = new.owner_id
  ) then
    raise exception 'job type does not belong to this account';
  end if;

  -- A new job whose title is exactly a job type gets that type, including an online booking.
  if tg_op = 'INSERT' and new.job_type_id is null and new.status in ('scheduled', 'in_progress') and btrim(new.title) <> '' then
    select t.id into new.job_type_id
    from public.job_types t
    where t.owner_id = new.owner_id
      and t.active
      and lower(btrim(t.name)) = lower(btrim(new.title))
    limit 1;
  end if;

  if new.status = 'completed' and (tg_op = 'INSERT' or old.status is distinct from 'completed') then
    -- Historical imports may insert a job already completed. Only block a status change.
    if tg_op = 'UPDATE' then
      reason := public.job_checklist_block_reason(new.id);
      if reason is not null then raise exception '%', reason; end if;
      select coalesce(b.visit_closeout_enabled, true), coalesce(b.visit_closeout_required, false)
        into ask_on, ask_required
      from public.business b where b.owner_id = new.owner_id;
      if coalesce(ask_on, true) and coalesce(ask_required, false)
         and (new.report_card_left is null or new.care_plan_offered is null) then
        raise exception 'Answer Report Card left and Care Plan offered before completing this job.';
      end if;
    end if;
  end if;
  return new;
end $$;

revoke all on function public.jobs_apply_type_and_gate() from public, anon;
grant execute on function public.jobs_apply_type_and_gate() to authenticated;

drop trigger if exists jobs_care_plan on public.jobs;
create trigger jobs_care_plan
  before insert or update on public.jobs
  for each row execute function public.jobs_apply_type_and_gate();

create or replace function public.jobs_sync_checklist()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'INSERT' or new.job_type_id is distinct from old.job_type_id then
    perform public.sync_job_checklist(new.id, false);
  end if;
  return null;
end $$;

revoke all on function public.jobs_sync_checklist() from public, anon;
grant execute on function public.jobs_sync_checklist() to authenticated;

drop trigger if exists jobs_sync_checklist on public.jobs;
create trigger jobs_sync_checklist
  after insert or update of job_type_id on public.jobs
  for each row execute function public.jobs_sync_checklist();

create or replace function public.resync_checklists_for_template(p_template_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare r record;
begin
  for r in
    select j.id
    from public.jobs j
    join public.checklist_templates t on t.job_type_id = j.job_type_id
    where t.id = p_template_id
      and j.status in ('scheduled', 'in_progress')
  loop
    perform public.sync_job_checklist(r.id, true);
  end loop;
end $$;

revoke all on function public.resync_checklists_for_template(uuid) from public, anon, authenticated;

create or replace function public.checklist_template_resync()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.resync_checklists_for_template(coalesce(new.id, old.id));
  return null;
end $$;

create or replace function public.checklist_template_item_resync()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.resync_checklists_for_template(coalesce(new.template_id, old.template_id));
  return null;
end $$;

revoke all on function public.checklist_template_resync() from public, anon;
revoke all on function public.checklist_template_item_resync() from public, anon;
grant execute on function public.checklist_template_resync() to authenticated;
grant execute on function public.checklist_template_item_resync() to authenticated;

drop trigger if exists checklist_templates_resync on public.checklist_templates;
create trigger checklist_templates_resync
  after update of required, name on public.checklist_templates
  for each row execute function public.checklist_template_resync();

drop trigger if exists checklist_template_items_resync on public.checklist_template_items;
create trigger checklist_template_items_resync
  after insert or update or delete on public.checklist_template_items
  for each row execute function public.checklist_template_item_resync();

create or replace function public.job_checklist_item_guard()
returns trigger
language plpgsql
set search_path = public
as $$
declare st text;
begin
  if tg_op = 'UPDATE' and (new.owner_id is distinct from old.owner_id or new.checklist_id is distinct from old.checklist_id) then
    raise exception 'This checklist item cannot be moved';
  end if;
  select c.status into st from public.job_checklists c where c.id = new.checklist_id;
  if st = 'submitted' and current_user in ('authenticated', 'anon') then
    raise exception 'This checklist is submitted. An owner or manager can reopen it.';
  end if;
  if new.kind = 'number'
     and new.attention_above is not null
     and new.number_value is not null
     and new.number_value > new.attention_above
     and new.result is distinct from 'N/A - not accessible' then
    new.result := 'Checked - Needs attention';
  end if;
  new.updated_at := now();
  return new;
end $$;

revoke all on function public.job_checklist_item_guard() from public, anon;
grant execute on function public.job_checklist_item_guard() to authenticated;

drop trigger if exists job_checklist_items_guard on public.job_checklist_items;
create trigger job_checklist_items_guard
  before insert or update on public.job_checklist_items
  for each row execute function public.job_checklist_item_guard();

create or replace function public.submit_job_checklist(p_job_id uuid)
returns public.job_checklists
language plpgsql
security definer
set search_path = public
as $$
declare
  c public.job_checklists;
  item public.job_checklist_items;
  who text;
begin
  if auth.uid() is null then raise exception 'Not signed in'; end if;
  if not public.billing_ok() then raise exception 'subscription required'; end if;
  if not public.can_any(array['jobs', 'calendar']) then raise exception 'You cannot submit this checklist'; end if;
  select * into c from public.job_checklists where job_id = p_job_id and owner_id = public.account_id();
  if not found then raise exception 'checklist not found'; end if;
  if c.status = 'submitted' then return c; end if;

  for item in
    select * from public.job_checklist_items where checklist_id = c.id order by sort_order, label
  loop
    if item.kind = 'number'
       and item.attention_above is not null
       and item.number_value is not null
       and item.number_value > item.attention_above
       and item.result is distinct from 'N/A - not accessible' then
      update public.job_checklist_items set result = 'Checked - Needs attention' where id = item.id;
      item.result := 'Checked - Needs attention';
    end if;
    if item.result is null then
      raise exception '% needs a result', item.label;
    end if;
    if item.kind = 'number' and item.result <> 'N/A - not accessible' and item.number_value is null then
      raise exception '% needs a number', item.label;
    end if;
    if item.result in ('Checked - Good (with note)', 'Checked - Needs attention', 'N/A - not accessible')
       and btrim(item.note) = '' then
      raise exception '% needs a note', item.label;
    end if;
    if item.result = 'Checked - Needs attention'
       and not exists (select 1 from public.job_checklist_photos p where p.item_id = item.id) then
      raise exception '% needs a photo', item.label;
    end if;
  end loop;

  select coalesce(
    (select tm.name from public.account_members am
      join public.team_members tm on tm.id = am.team_member_id
      where am.user_id = auth.uid() limit 1),
    'Owner'
  ) into who;

  update public.job_checklists
     set status = 'submitted',
         submitted_at = now(),
         submitted_by = auth.uid(),
         submitted_name = who
   where id = c.id
   returning * into c;
  return c;
end $$;

revoke all on function public.submit_job_checklist(uuid) from public, anon;
grant execute on function public.submit_job_checklist(uuid) to authenticated;

create or replace function public.reopen_job_checklist(p_job_id uuid)
returns public.job_checklists
language plpgsql
security definer
set search_path = public
as $$
declare c public.job_checklists;
begin
  if auth.uid() is null then raise exception 'Not signed in'; end if;
  if not public.billing_ok() then raise exception 'subscription required'; end if;
  if not public.is_manager() then
    raise exception 'Only an owner or manager can reopen a checklist';
  end if;
  select * into c from public.job_checklists where job_id = p_job_id and owner_id = public.account_id();
  if not found then raise exception 'checklist not found'; end if;
  update public.job_checklists
     set status = 'open',
         submitted_at = null,
         submitted_by = null,
         submitted_name = ''
   where id = c.id
   returning * into c;
  return c;
end $$;

revoke all on function public.reopen_job_checklist(uuid) from public, anon;
grant execute on function public.reopen_job_checklist(uuid) to authenticated;

create or replace function public.invoices_checklist_gate()
returns trigger
language plpgsql
set search_path = public
as $$
declare reason text;
begin
  if new.job_id is not null and (tg_op = 'INSERT' or new.job_id is distinct from old.job_id) then
    reason := public.job_checklist_block_reason(new.job_id);
    if reason is not null then raise exception '%', reason; end if;
  end if;
  return new;
end $$;

revoke all on function public.invoices_checklist_gate() from public, anon;
grant execute on function public.invoices_checklist_gate() to authenticated;

drop trigger if exists invoices_checklist_gate on public.invoices;
create trigger invoices_checklist_gate
  before insert or update of job_id on public.invoices
  for each row execute function public.invoices_checklist_gate();

-- Paying in full still completes the job, unless the checklist or a required closeout is unfinished.
-- Skipping the status change keeps the payment, instead of rolling it back.
create or replace function public.mark_invoice_paid() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  inv public.invoices;
  paid bigint;
  reason text;
  ask_on boolean;
  ask_required boolean;
  card_left boolean;
  plan_offered boolean;
  job_status text;
begin
  select * into inv from public.invoices where id = new.invoice_id;
  select coalesce(sum(amount_cents), 0) into paid from public.payments where invoice_id = new.invoice_id;
  if inv.status <> 'void' and paid >= public.invoice_total_cents(inv) then
    update public.invoices set status = 'paid' where id = inv.id;
    if inv.job_id is not null then
      reason := public.job_checklist_block_reason(inv.job_id);
      select j.status, j.report_card_left, j.care_plan_offered, coalesce(b.visit_closeout_enabled, true), coalesce(b.visit_closeout_required, false)
        into job_status, card_left, plan_offered, ask_on, ask_required
      from public.jobs j
      left join public.business b on b.owner_id = j.owner_id
      where j.id = inv.job_id;
      if reason is null
         and job_status is distinct from 'canceled'
         and not (coalesce(ask_on, true) and coalesce(ask_required, false) and (card_left is null or plan_offered is null)) then
        update public.jobs set status = 'completed' where id = inv.job_id and status <> 'canceled';
        update public.leads set stage = 'completed' where job_id = inv.job_id and stage = 'work_order';
      end if;
    end if;
  end if;
  return null;
end $$;

revoke all on function public.mark_invoice_paid() from public, anon, authenticated;

create or replace function public.record_payment(p_invoice_id uuid, p_amount_cents int, p_method text)
returns public.payments
language plpgsql
security definer
set search_path = public
as $$
declare
  inv public.invoices;
  paid bigint;
  out public.payments;
  reason text;
begin
  if auth.uid() is null then raise exception 'Not signed in'; end if;
  if not public.billing_ok() then raise exception 'subscription required'; end if;
  if not public.can_any(array['invoices', 'import']) then
    raise exception 'You cannot record payments';
  end if;
  if p_method not in ('cash','check','other') then raise exception 'card payments are recorded automatically'; end if;
  select * into inv from public.invoices where id = p_invoice_id and owner_id = public.account_id();
  if not found then raise exception 'invoice not found'; end if;
  if inv.status in ('void','draft') then raise exception 'send the invoice before recording a payment'; end if;
  if inv.job_id is not null then
    reason := public.job_checklist_block_reason(inv.job_id);
    if reason is not null then raise exception '%', reason; end if;
  end if;
  select coalesce(sum(amount_cents), 0) into paid from public.payments where invoice_id = inv.id;
  if p_amount_cents <= 0 or paid + p_amount_cents > public.invoice_total_cents(inv) then
    raise exception 'amount is more than the balance due';
  end if;
  insert into public.payments (owner_id, invoice_id, amount_cents, method)
  values (inv.owner_id, inv.id, p_amount_cents, p_method) returning * into out;
  return out;
end $$;

revoke all on function public.record_payment(uuid, int, text) from public, anon;
grant execute on function public.record_payment(uuid, int, text) to authenticated;

-- ---------- RLS ----------

alter table public.job_types enable row level security;
alter table public.checklist_templates enable row level security;
alter table public.checklist_template_items enable row level security;
alter table public.job_checklists enable row level security;
alter table public.job_checklist_items enable row level security;
alter table public.job_checklist_photos enable row level security;

create policy "read job_types" on public.job_types for select to authenticated
  using (
    owner_id = (select public.account_id())
    and (select public.billing_can_read())
    and (select public.can_any(array['jobs', 'calendar', 'templates', 'settings', 'import']))
  );
create policy "insert job_types" on public.job_types for insert to authenticated
  with check (
    owner_id = (select public.account_id())
    and (select public.billing_ok())
    and (select public.can_any(array['templates', 'settings']))
  );
create policy "update job_types" on public.job_types for update to authenticated
  using (
    owner_id = (select public.account_id())
    and (select public.billing_ok())
    and (select public.can_any(array['templates', 'settings']))
  )
  with check (
    owner_id = (select public.account_id())
    and (select public.billing_ok())
    and (select public.can_any(array['templates', 'settings']))
  );
create policy "delete job_types" on public.job_types for delete to authenticated
  using (
    owner_id = (select public.account_id())
    and (select public.billing_ok())
    and (select public.can_any(array['templates', 'settings']))
  );

create policy "read checklist_templates" on public.checklist_templates for select to authenticated
  using (
    owner_id = (select public.account_id())
    and (select public.billing_can_read())
    and (select public.can_any(array['jobs', 'calendar', 'templates', 'settings']))
  );
create policy "insert checklist_templates" on public.checklist_templates for insert to authenticated
  with check (
    owner_id = (select public.account_id())
    and (select public.billing_ok())
    and (select public.can_any(array['templates', 'settings']))
  );
create policy "update checklist_templates" on public.checklist_templates for update to authenticated
  using (
    owner_id = (select public.account_id())
    and (select public.billing_ok())
    and (select public.can_any(array['templates', 'settings']))
  )
  with check (
    owner_id = (select public.account_id())
    and (select public.billing_ok())
    and (select public.can_any(array['templates', 'settings']))
  );
create policy "delete checklist_templates" on public.checklist_templates for delete to authenticated
  using (
    owner_id = (select public.account_id())
    and (select public.billing_ok())
    and (select public.can_any(array['templates', 'settings']))
  );

create policy "read checklist_template_items" on public.checklist_template_items for select to authenticated
  using (
    owner_id = (select public.account_id())
    and (select public.billing_can_read())
    and (select public.can_any(array['jobs', 'calendar', 'templates', 'settings']))
  );
create policy "insert checklist_template_items" on public.checklist_template_items for insert to authenticated
  with check (
    owner_id = (select public.account_id())
    and (select public.billing_ok())
    and (select public.can_any(array['templates', 'settings']))
  );
create policy "update checklist_template_items" on public.checklist_template_items for update to authenticated
  using (
    owner_id = (select public.account_id())
    and (select public.billing_ok())
    and (select public.can_any(array['templates', 'settings']))
  )
  with check (
    owner_id = (select public.account_id())
    and (select public.billing_ok())
    and (select public.can_any(array['templates', 'settings']))
  );
create policy "delete checklist_template_items" on public.checklist_template_items for delete to authenticated
  using (
    owner_id = (select public.account_id())
    and (select public.billing_ok())
    and (select public.can_any(array['templates', 'settings']))
  );

-- The filled-in checklist is read with the job. Status changes go through submit and reopen.
create policy "read job_checklists" on public.job_checklists for select to authenticated
  using (
    owner_id = (select public.account_id())
    and (select public.billing_can_read())
    and (select public.can_any(array['jobs', 'calendar', 'import']))
  );

create policy "read job_checklist_items" on public.job_checklist_items for select to authenticated
  using (
    owner_id = (select public.account_id())
    and (select public.billing_can_read())
    and (select public.can_any(array['jobs', 'calendar', 'import']))
  );
create policy "update job_checklist_items" on public.job_checklist_items for update to authenticated
  using (
    owner_id = (select public.account_id())
    and (select public.billing_ok())
    and (select public.can_any(array['jobs', 'calendar']))
    and exists (
      select 1 from public.job_checklists c
      where c.id = checklist_id and c.owner_id = (select public.account_id()) and c.status = 'open'
    )
  )
  with check (
    owner_id = (select public.account_id())
    and (select public.billing_ok())
    and (select public.can_any(array['jobs', 'calendar']))
    and exists (
      select 1 from public.job_checklists c
      where c.id = checklist_id and c.owner_id = (select public.account_id()) and c.status = 'open'
    )
  );

create policy "read job_checklist_photos" on public.job_checklist_photos for select to authenticated
  using (
    owner_id = (select public.account_id())
    and (select public.billing_can_read())
    and (select public.can_any(array['jobs', 'calendar', 'import']))
  );
create policy "insert job_checklist_photos" on public.job_checklist_photos for insert to authenticated
  with check (
    owner_id = (select public.account_id())
    and (select public.billing_ok())
    and (select public.can_any(array['jobs', 'calendar']))
    and exists (
      select 1 from public.job_checklist_items i
      join public.job_checklists c on c.id = i.checklist_id
      where i.id = item_id
        and i.owner_id = (select public.account_id())
        and c.status = 'open'
    )
  );
create policy "delete job_checklist_photos" on public.job_checklist_photos for delete to authenticated
  using (
    owner_id = (select public.account_id())
    and (select public.billing_ok())
    and (select public.can_any(array['jobs', 'calendar']))
    and exists (
      select 1 from public.job_checklist_items i
      join public.job_checklists c on c.id = i.checklist_id
      where i.id = item_id and c.status = 'open'
    )
  );

revoke all on table public.job_types from public, anon, authenticated;
revoke all on table public.checklist_templates from public, anon, authenticated;
revoke all on table public.checklist_template_items from public, anon, authenticated;
revoke all on table public.job_checklists from public, anon, authenticated;
revoke all on table public.job_checklist_items from public, anon, authenticated;
revoke all on table public.job_checklist_photos from public, anon, authenticated;

grant select, insert, update, delete on table public.job_types to authenticated;
grant select, insert, update, delete on table public.checklist_templates to authenticated;
grant select, insert, update, delete on table public.checklist_template_items to authenticated;
grant select on table public.job_checklists to authenticated;
grant select, update on table public.job_checklist_items to authenticated;
grant select, insert, delete on table public.job_checklist_photos to authenticated;

grant select, insert, update, delete on table public.job_types to service_role;
grant select, insert, update, delete on table public.checklist_templates to service_role;
grant select, insert, update, delete on table public.checklist_template_items to service_role;
grant select, insert, update, delete on table public.job_checklists to service_role;
grant select, insert, update, delete on table public.job_checklist_items to service_role;
grant select, insert, update, delete on table public.job_checklist_photos to service_role;

create policy "read job photos" on storage.objects for select to authenticated
  using (
    bucket_id = 'job-photos'
    and (storage.foldername(name))[1] = (select public.account_id())::text
    and (select public.billing_can_read())
    and (select public.can_any(array['jobs', 'calendar', 'import']))
  );
create policy "insert job photos" on storage.objects for insert to authenticated
  with check (
    bucket_id = 'job-photos'
    and (storage.foldername(name))[1] = (select public.account_id())::text
    and (select public.billing_ok())
    and (select public.can_any(array['jobs', 'calendar']))
  );
create policy "update job photos" on storage.objects for update to authenticated
  using (
    bucket_id = 'job-photos'
    and (storage.foldername(name))[1] = (select public.account_id())::text
    and (select public.billing_ok())
    and (select public.can_any(array['jobs', 'calendar']))
  )
  with check (
    bucket_id = 'job-photos'
    and (storage.foldername(name))[1] = (select public.account_id())::text
    and (select public.billing_ok())
    and (select public.can_any(array['jobs', 'calendar']))
  );
create policy "delete job photos" on storage.objects for delete to authenticated
  using (
    bucket_id = 'job-photos'
    and (storage.foldername(name))[1] = (select public.account_id())::text
    and (select public.billing_ok())
    and (select public.can_any(array['jobs', 'calendar']))
  );

do $$
begin
  if to_regprocedure('public.log_change()') is not null then
    execute 'drop trigger if exists log_change on public.job_types';
    execute 'create trigger log_change after insert or update or delete on public.job_types for each row execute function public.log_change()';
    execute 'drop trigger if exists log_change on public.checklist_templates';
    execute 'create trigger log_change after insert or update or delete on public.checklist_templates for each row execute function public.log_change()';
    execute 'drop trigger if exists log_change on public.checklist_template_items';
    execute 'create trigger log_change after insert or update or delete on public.checklist_template_items for each row execute function public.log_change()';
    execute 'drop trigger if exists log_change on public.job_checklists';
    execute 'create trigger log_change after insert or update or delete on public.job_checklists for each row execute function public.log_change()';
  end if;
end $$;

notify pgrst, 'reload schema';
