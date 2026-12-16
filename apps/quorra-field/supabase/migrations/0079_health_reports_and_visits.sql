-- Health reports and membership visit gaps.
-- Not applied from this repo. Run it in Supabase after 0078, then deploy
-- send-document, portal-view, membership-portal, and the membership webhook path
-- (membership-manage stays as it is; cancel and checkout live in _shared/membership.ts).
-- Does not write to Stripe by itself.

alter table public.checklist_templates
  add column if not exists report_title text not null default '';

comment on column public.checklist_templates.report_title is
  'Title printed on the visit report. Blank uses the checklist name.';

alter table public.jobs
  add column if not exists unscheduled boolean not null default false;

alter table public.jobs alter column start_at drop not null;
alter table public.jobs alter column end_at drop not null;

alter table public.jobs drop constraint if exists jobs_schedule_shape;
alter table public.jobs add constraint jobs_schedule_shape check (
  (unscheduled and start_at is null and end_at is null)
  or (not unscheduled and start_at is not null and end_at is not null)
);

comment on column public.jobs.unscheduled is
  'Included yearly visit that has not been put on the calendar yet.';

-- One frozen report per checklist. Resubmitting replaces the row.
create table public.job_reports (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id) on delete cascade,
  job_id uuid not null references public.jobs (id) on delete cascade,
  customer_id uuid not null references public.customers (id) on delete cascade,
  checklist_id uuid not null unique references public.job_checklists (id) on delete cascade,
  template_id uuid references public.checklist_templates (id) on delete set null,
  title text not null,
  score_percent int check (score_percent is null or (score_percent >= 0 and score_percent <= 100)),
  pass_count int not null default 0,
  answered_count int not null default 0,
  snapshot jsonb not null,
  storage_path text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint job_reports_snapshot_size check (octet_length(snapshot::text) <= 200000),
  constraint job_reports_title_len check (char_length(btrim(title)) between 1 and 120)
);

comment on table public.job_reports is
  'Frozen visit report. snapshot is the scored results. storage_path is the PDF in the job-reports bucket, or empty until the file is saved.';

create index job_reports_owner_id_idx on public.job_reports (owner_id);
create index job_reports_job_id_idx on public.job_reports (job_id);
create index job_reports_customer_id_idx on public.job_reports (customer_id, created_at desc);
create index job_reports_template_id_idx on public.job_reports (template_id);

insert into storage.buckets (id, name, public, file_size_limit)
values ('job-reports', 'job-reports', false, 10485760)
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit;

-- Included yearly visit: one row per membership year, so a webhook retry cannot create a second job.
create table public.membership_visits (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id) on delete cascade,
  membership_id uuid not null references public.memberships (id) on delete cascade,
  year_start date not null,
  job_id uuid references public.jobs (id) on delete set null,
  created_at timestamptz not null default now(),
  unique (membership_id, year_start)
);

comment on table public.membership_visits is
  'The unscheduled yearly visit for one membership year. The unique pair stops a second job when Stripe retries the webhook.';

create index membership_visits_owner_id_idx on public.membership_visits (owner_id);
create index membership_visits_job_id_idx on public.membership_visits (job_id);

alter table public.membership_plans
  add column if not exists visit_job_type_id uuid references public.job_types (id) on delete set null,
  add column if not exists minimum_months int;

alter table public.membership_plans drop constraint if exists membership_plans_minimum_months;
alter table public.membership_plans add constraint membership_plans_minimum_months
  check (minimum_months is null or (minimum_months >= 1 and minimum_months <= 36));

comment on column public.membership_plans.visit_job_type_id is
  'When set, an active membership gets one unscheduled job of this type per membership year.';
comment on column public.membership_plans.minimum_months is
  'Optional minimum term for a monthly plan. Null means the customer can cancel anytime.';

create index membership_plans_visit_job_type_id_idx on public.membership_plans (visit_job_type_id);

alter table public.memberships
  add column if not exists minimum_term_ends_at timestamptz;

comment on column public.memberships.minimum_term_ends_at is
  'Customer self-cancel is blocked until this time. Staff can still cancel. Null means no minimum term.';

-- Clients cannot invent or clear a minimum term. The membership edge function sets it.
create or replace function public.guard_membership_term()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if current_user in ('authenticated', 'anon') then
    if tg_op = 'INSERT' then
      new.minimum_term_ends_at := null;
    elsif new.minimum_term_ends_at is distinct from old.minimum_term_ends_at then
      new.minimum_term_ends_at := old.minimum_term_ends_at;
    end if;
  end if;
  return new;
end $$;

revoke all on function public.guard_membership_term() from public, anon;
grant execute on function public.guard_membership_term() to authenticated;

drop trigger if exists memberships_guard_term on public.memberships;
create trigger memberships_guard_term
  before insert or update on public.memberships
  for each row execute function public.guard_membership_term();

alter table public.job_reports enable row level security;
alter table public.membership_visits enable row level security;

create policy "read job_reports" on public.job_reports for select to authenticated
  using (
    owner_id = (select public.account_id())
    and (select public.billing_can_read())
    and (select public.can_any(array['jobs', 'calendar', 'customers']))
  );
create policy "insert job_reports" on public.job_reports for insert to authenticated
  with check (
    owner_id = (select public.account_id())
    and (select public.billing_ok())
    and (select public.can_any(array['jobs', 'calendar']))
  );
create policy "update job_reports" on public.job_reports for update to authenticated
  using (
    owner_id = (select public.account_id())
    and (select public.billing_ok())
    and (select public.can_any(array['jobs', 'calendar']))
  )
  with check (
    owner_id = (select public.account_id())
    and (select public.billing_ok())
    and (select public.can_any(array['jobs', 'calendar']))
  );
create policy "delete job_reports" on public.job_reports for delete to authenticated
  using (
    owner_id = (select public.account_id())
    and (select public.billing_ok())
    and (select public.is_manager())
  );

-- The visit rows are written by the membership webhook (service role). The office can read them.
create policy "read membership_visits" on public.membership_visits for select to authenticated
  using (
    owner_id = (select public.account_id())
    and (select public.billing_can_read())
    and (select public.can_any(array['jobs', 'calendar', 'plans']))
  );

revoke all on table public.job_reports from public, anon, authenticated;
revoke all on table public.membership_visits from public, anon, authenticated;
grant select, insert, update, delete on table public.job_reports to authenticated;
grant select on table public.membership_visits to authenticated;
grant select, insert, update, delete on table public.job_reports to service_role;
grant select, insert, update, delete on table public.membership_visits to service_role;

create policy "read job report pdfs" on storage.objects for select to authenticated
  using (
    bucket_id = 'job-reports'
    and (storage.foldername(name))[1] = (select public.account_id())::text
    and (select public.billing_can_read())
    and (select public.can_any(array['jobs', 'calendar', 'customers']))
  );
create policy "insert job report pdfs" on storage.objects for insert to authenticated
  with check (
    bucket_id = 'job-reports'
    and (storage.foldername(name))[1] = (select public.account_id())::text
    and (select public.billing_ok())
    and (select public.can_any(array['jobs', 'calendar']))
  );
create policy "update job report pdfs" on storage.objects for update to authenticated
  using (
    bucket_id = 'job-reports'
    and (storage.foldername(name))[1] = (select public.account_id())::text
    and (select public.billing_ok())
    and (select public.can_any(array['jobs', 'calendar']))
  )
  with check (
    bucket_id = 'job-reports'
    and (storage.foldername(name))[1] = (select public.account_id())::text
    and (select public.billing_ok())
    and (select public.can_any(array['jobs', 'calendar']))
  );
create policy "delete job report pdfs" on storage.objects for delete to authenticated
  using (
    bucket_id = 'job-reports'
    and (storage.foldername(name))[1] = (select public.account_id())::text
    and (select public.billing_ok())
    and (select public.is_manager())
  );

do $$
begin
  if to_regprocedure('public.log_change()') is not null then
    execute 'drop trigger if exists log_change on public.job_reports';
    execute 'create trigger log_change after insert or update or delete on public.job_reports for each row execute function public.log_change()';
  end if;
end $$;

notify pgrst, 'reload schema';
