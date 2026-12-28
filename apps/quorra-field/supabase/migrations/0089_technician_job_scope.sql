-- Technicians only see and change jobs assigned to them. Owners, managers,
-- office, and sales keep every job on the account. The app already hides
-- other people's jobs from a technician; this puts the same rule in RLS so
-- a direct API call cannot read or edit them.
--
-- Saving a job asks for the new row back. A technician therefore cannot
-- create an unassigned job or reassign a job away from themselves: that row
-- would fail the SELECT policy. The app assigns new technician jobs to the
-- signed-in person and leaves reassignment to the office.
--
-- Checklist rows, visit reports, membership visit links, and the matching
-- storage objects follow the same job. Security-definer checklist RPCs
-- bypass RLS, so they check assignment themselves.
--
-- Apply after 0088. Postgres 17. Idempotent: functions are replaced and
-- policies are dropped before they are created. Do not run this from the app.

create index if not exists jobs_owner_assigned_to_idx on public.jobs (owner_id, assigned_to);
create index if not exists request_limits_created_at_idx on public.request_limits (created_at);

-- Jobs store the assignee as team_members.name. A rename must keep that
-- string in sync or a technician would lose the jobs assigned to them.
create or replace function public.sync_team_member_job_assignment()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.name is distinct from old.name
     and btrim(coalesce(old.name, '')) <> '' then
    update public.jobs
       set assigned_to = new.name
     where owner_id = new.owner_id
       and assigned_to = old.name;
  end if;
  return new;
end $$;

revoke all on function public.sync_team_member_job_assignment() from public, anon, authenticated;

drop trigger if exists team_members_sync_job_assignment on public.team_members;
create trigger team_members_sync_job_assignment
  after update of name on public.team_members
  for each row execute function public.sync_team_member_job_assignment();

-- request_limits is written by public edge functions. Existing migrations do
-- not enable pg_cron, so the rate-limit helper calls this and also falls
-- back to a direct delete of rows older than 24 hours.
create or replace function public.prune_request_limits()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare n integer;
begin
  delete from public.request_limits
   where created_at < now() - interval '24 hours';
  get diagnostics n = row_count;
  return n;
end $$;

revoke all on function public.prune_request_limits() from public, anon, authenticated;
grant execute on function public.prune_request_limits() to service_role;

-- Cast a storage path segment only when it is a UUID. A bad segment returns
-- null instead of raising, so policy checks on other buckets stay safe.
create or replace function public.safe_uuid(p_text text) returns uuid
language plpgsql
immutable
set search_path = public
as $$
begin
  if p_text is null or p_text !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    return null;
  end if;
  return p_text::uuid;
end $$;

revoke all on function public.safe_uuid(text) from public, anon;
grant execute on function public.safe_uuid(text) to authenticated;

create or replace function public.my_member_name() returns text
language sql
stable
security definer
set search_path = public
as $$
  select tm.name
  from public.account_members am
  join public.team_members tm on tm.id = am.team_member_id
  where am.user_id = auth.uid()
$$;

revoke all on function public.my_member_name() from public, anon;
grant execute on function public.my_member_name() to authenticated;

-- A login with no team row is the business owner. Every role except
-- Technician keeps the full job list, matching src/lib/app.tsx.
create or replace function public.sees_all_jobs() returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select public.my_role() is distinct from 'Technician';
$$;

revoke all on function public.sees_all_jobs() from public, anon;
grant execute on function public.sees_all_jobs() to authenticated;

create or replace function public.can_see_job(p_assigned_to text) returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select public.sees_all_jobs()
      or (
        btrim(coalesce(p_assigned_to, '')) <> ''
        and btrim(coalesce(p_assigned_to, '')) = btrim(coalesce(public.my_member_name(), ''))
      );
$$;

revoke all on function public.can_see_job(text) from public, anon;
grant execute on function public.can_see_job(text) to authenticated;

create or replace function public.can_see_job_id(p_job_id uuid) returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.jobs j
    where j.id = p_job_id
      and j.owner_id = public.account_id()
      and public.can_see_job(j.assigned_to)
  );
$$;

revoke all on function public.can_see_job_id(uuid) from public, anon;
grant execute on function public.can_see_job_id(uuid) to authenticated;

create or replace function public.can_see_checklist_item(p_item_id uuid) returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.job_checklist_items i
    join public.job_checklists c on c.id = i.checklist_id
    where i.id = p_item_id
      and public.can_see_job_id(c.job_id)
  );
$$;

revoke all on function public.can_see_checklist_item(uuid) from public, anon;
grant execute on function public.can_see_checklist_item(uuid) to authenticated;

-- ---------- jobs ----------

drop policy if exists "read jobs" on public.jobs;
drop policy if exists "insert jobs" on public.jobs;
drop policy if exists "update jobs" on public.jobs;
drop policy if exists "delete jobs" on public.jobs;

create policy "read jobs" on public.jobs for select
  using (
    owner_id = (select public.account_id())
    and (select public.billing_can_read())
    and (select public.can_any(array['jobs', 'calendar', 'import']))
    and (select public.can_see_job(assigned_to))
  );
create policy "insert jobs" on public.jobs for insert
  with check (
    owner_id = (select public.account_id())
    and (select public.billing_ok())
    and (select public.can_any(array['jobs', 'calendar', 'import']))
    and (select public.can_see_job(assigned_to))
  );
create policy "update jobs" on public.jobs for update
  using (
    owner_id = (select public.account_id())
    and (select public.billing_ok())
    and (select public.can_any(array['jobs', 'calendar', 'import']))
    and (select public.can_see_job(assigned_to))
  )
  with check (
    owner_id = (select public.account_id())
    and (select public.billing_ok())
    and (select public.can_any(array['jobs', 'calendar', 'import']))
    and (select public.can_see_job(assigned_to))
  );
create policy "delete jobs" on public.jobs for delete
  using (
    owner_id = (select public.account_id())
    and (select public.billing_ok())
    and (select public.can_any(array['settings', 'leads']))
    and (select public.can_see_job(assigned_to))
  );

-- ---------- checklists, reports, membership visits ----------

drop policy if exists "read job_checklists" on public.job_checklists;
create policy "read job_checklists" on public.job_checklists for select to authenticated
  using (
    owner_id = (select public.account_id())
    and (select public.billing_can_read())
    and (select public.can_any(array['jobs', 'calendar', 'import']))
    and (select public.can_see_job_id(job_id))
  );

drop policy if exists "read job_checklist_items" on public.job_checklist_items;
drop policy if exists "update job_checklist_items" on public.job_checklist_items;
create policy "read job_checklist_items" on public.job_checklist_items for select to authenticated
  using (
    owner_id = (select public.account_id())
    and (select public.billing_can_read())
    and (select public.can_any(array['jobs', 'calendar', 'import']))
    and (select public.can_see_checklist_item(id))
  );
create policy "update job_checklist_items" on public.job_checklist_items for update to authenticated
  using (
    owner_id = (select public.account_id())
    and (select public.billing_ok())
    and (select public.can_any(array['jobs', 'calendar']))
    and (select public.can_see_checklist_item(id))
    and exists (
      select 1 from public.job_checklists c
      where c.id = checklist_id and c.owner_id = (select public.account_id()) and c.status = 'open'
    )
  )
  with check (
    owner_id = (select public.account_id())
    and (select public.billing_ok())
    and (select public.can_any(array['jobs', 'calendar']))
    and (select public.can_see_checklist_item(id))
    and exists (
      select 1 from public.job_checklists c
      where c.id = checklist_id and c.owner_id = (select public.account_id()) and c.status = 'open'
    )
  );

drop policy if exists "read job_checklist_photos" on public.job_checklist_photos;
drop policy if exists "insert job_checklist_photos" on public.job_checklist_photos;
drop policy if exists "delete job_checklist_photos" on public.job_checklist_photos;
create policy "read job_checklist_photos" on public.job_checklist_photos for select to authenticated
  using (
    owner_id = (select public.account_id())
    and (select public.billing_can_read())
    and (select public.can_any(array['jobs', 'calendar', 'import']))
    and (select public.can_see_checklist_item(item_id))
  );
create policy "insert job_checklist_photos" on public.job_checklist_photos for insert to authenticated
  with check (
    owner_id = (select public.account_id())
    and (select public.billing_ok())
    and (select public.can_any(array['jobs', 'calendar']))
    and (select public.can_see_checklist_item(item_id))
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
    and (select public.can_see_checklist_item(item_id))
    and exists (
      select 1 from public.job_checklist_items i
      join public.job_checklists c on c.id = i.checklist_id
      where i.id = item_id and c.status = 'open'
    )
  );

drop policy if exists "read job_reports" on public.job_reports;
drop policy if exists "insert job_reports" on public.job_reports;
drop policy if exists "update job_reports" on public.job_reports;
drop policy if exists "delete job_reports" on public.job_reports;
create policy "read job_reports" on public.job_reports for select to authenticated
  using (
    owner_id = (select public.account_id())
    and (select public.billing_can_read())
    and (select public.can_any(array['jobs', 'calendar', 'customers']))
    and (select public.can_see_job_id(job_id))
  );
create policy "insert job_reports" on public.job_reports for insert to authenticated
  with check (
    owner_id = (select public.account_id())
    and (select public.billing_ok())
    and (select public.can_any(array['jobs', 'calendar']))
    and (select public.can_see_job_id(job_id))
  );
create policy "update job_reports" on public.job_reports for update to authenticated
  using (
    owner_id = (select public.account_id())
    and (select public.billing_ok())
    and (select public.can_any(array['jobs', 'calendar']))
    and (select public.can_see_job_id(job_id))
  )
  with check (
    owner_id = (select public.account_id())
    and (select public.billing_ok())
    and (select public.can_any(array['jobs', 'calendar']))
    and (select public.can_see_job_id(job_id))
  );
create policy "delete job_reports" on public.job_reports for delete to authenticated
  using (
    owner_id = (select public.account_id())
    and (select public.billing_ok())
    and (select public.is_manager())
    and (select public.can_see_job_id(job_id))
  );

drop policy if exists "read membership_visits" on public.membership_visits;
create policy "read membership_visits" on public.membership_visits for select to authenticated
  using (
    owner_id = (select public.account_id())
    and (select public.billing_can_read())
    and (select public.can_any(array['jobs', 'calendar', 'plans']))
    and (
      (select public.sees_all_jobs())
      or (job_id is not null and (select public.can_see_job_id(job_id)))
    )
  );

-- ---------- storage ----------

drop policy if exists "read job photos" on storage.objects;
drop policy if exists "insert job photos" on storage.objects;
drop policy if exists "update job photos" on storage.objects;
drop policy if exists "delete job photos" on storage.objects;

create policy "read job photos" on storage.objects for select to authenticated
  using (
    bucket_id = 'job-photos'
    and (storage.foldername(name))[1] = (select public.account_id())::text
    and (select public.billing_can_read())
    and (select public.can_any(array['jobs', 'calendar', 'import']))
    and (select public.can_see_checklist_item(public.safe_uuid((storage.foldername(name))[2])))
  );
create policy "insert job photos" on storage.objects for insert to authenticated
  with check (
    bucket_id = 'job-photos'
    and (storage.foldername(name))[1] = (select public.account_id())::text
    and (select public.billing_ok())
    and (select public.can_any(array['jobs', 'calendar']))
    and (select public.can_see_checklist_item(public.safe_uuid((storage.foldername(name))[2])))
  );
create policy "update job photos" on storage.objects for update to authenticated
  using (
    bucket_id = 'job-photos'
    and (storage.foldername(name))[1] = (select public.account_id())::text
    and (select public.billing_ok())
    and (select public.can_any(array['jobs', 'calendar']))
    and (select public.can_see_checklist_item(public.safe_uuid((storage.foldername(name))[2])))
  )
  with check (
    bucket_id = 'job-photos'
    and (storage.foldername(name))[1] = (select public.account_id())::text
    and (select public.billing_ok())
    and (select public.can_any(array['jobs', 'calendar']))
    and (select public.can_see_checklist_item(public.safe_uuid((storage.foldername(name))[2])))
  );
create policy "delete job photos" on storage.objects for delete to authenticated
  using (
    bucket_id = 'job-photos'
    and (storage.foldername(name))[1] = (select public.account_id())::text
    and (select public.billing_ok())
    and (select public.can_any(array['jobs', 'calendar']))
    and (select public.can_see_checklist_item(public.safe_uuid((storage.foldername(name))[2])))
  );

drop policy if exists "read job report pdfs" on storage.objects;
drop policy if exists "insert job report pdfs" on storage.objects;
drop policy if exists "update job report pdfs" on storage.objects;
drop policy if exists "delete job report pdfs" on storage.objects;

create policy "read job report pdfs" on storage.objects for select to authenticated
  using (
    bucket_id = 'job-reports'
    and (storage.foldername(name))[1] = (select public.account_id())::text
    and (select public.billing_can_read())
    and (select public.can_any(array['jobs', 'calendar', 'customers']))
    and exists (
      select 1 from public.job_reports r
      where r.owner_id = (select public.account_id())
        and (r.storage_path = name or name = lower(r.owner_id::text) || '/' || r.id::text || '.pdf')
        and public.can_see_job_id(r.job_id)
    )
  );
-- The app uploads the PDF before the job_reports row exists, so insert and
-- update stay on the account folder. Reading a PDF still requires a report
-- on a job this login is allowed to see.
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

-- ---------- checklist RPCs (security definer, so RLS does not apply) ----------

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
  if auth.uid() is not null and not public.can_see_job_id(p_job_id) then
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
  if not public.can_see_job_id(p_job_id) then
    raise exception 'job not found';
  end if;
  return public.sync_job_checklist(p_job_id, false);
end $$;

revoke all on function public.ensure_job_checklist(uuid) from public, anon;
grant execute on function public.ensure_job_checklist(uuid) to authenticated;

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
  if not public.can_see_job_id(p_job_id) then raise exception 'checklist not found'; end if;
  select * into c from public.job_checklists where job_id = p_job_id and owner_id = public.account_id();
  if not found then raise exception 'checklist not found'; end if;
  if c.status = 'submitted' then
    perform public.save_checklist_report(c.id);
    return c;
  end if;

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

  perform public.save_checklist_report(c.id);
  return c;
end $$;

revoke all on function public.submit_job_checklist(uuid) from public, anon;
grant execute on function public.submit_job_checklist(uuid) to authenticated;
