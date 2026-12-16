-- Save the Report Card inside submit_job_checklist.
-- The client used to insert job_reports without owner_id. That column is required and has no default,
-- so every insert failed and the error was only a toast. This function writes the row itself.
-- Reopening a checklist keeps the Report Card. The next submit replaces the snapshot.
-- Apply after 0081. Do not run this from the app.

create or replace function public.save_checklist_report(p_checklist_id uuid)
returns public.job_reports
language plpgsql
security definer
set search_path = public
as $$
declare
  c public.job_checklists;
  j public.jobs;
  title text;
  pass_n int := 0;
  fail_n int := 0;
  skip_n int := 0;
  answered int;
  pct int;
  items jsonb;
  steps jsonb;
  snap jsonb;
  summary text;
  existing uuid;
  out public.job_reports;
begin
  select * into c from public.job_checklists where id = p_checklist_id;
  if not found then raise exception 'checklist not found'; end if;
  select * into j from public.jobs where id = c.job_id;
  if not found then raise exception 'job not found'; end if;

  select left(coalesce(nullif(btrim(t.report_title), ''), nullif(btrim(t.name), ''), 'Report Card'), 120)
    into title
  from public.checklist_templates t
  where t.id = c.template_id;
  if title is null or btrim(title) = '' then title := 'Report Card'; end if;

  select
    count(*) filter (where i.result in ('Checked - Good', 'Checked - Good (with note)')),
    count(*) filter (where i.result = 'Checked - Needs attention'),
    count(*) filter (where i.result is null or i.result not in ('Checked - Good', 'Checked - Good (with note)', 'Checked - Needs attention'))
  into pass_n, fail_n, skip_n
  from public.job_checklist_items i
  where i.checklist_id = c.id;

  answered := pass_n + fail_n;
  pct := case when answered = 0 then null else round(pass_n::numeric / answered * 100)::int end;
  summary := case
    when answered = 0 then 'Nothing was scored. Not-accessible items are left out of the score.'
    else answered::text || ' scored item' || case when answered = 1 then '' else 's' end
      || ': ' || pass_n::text || ' passed, ' || fail_n::text
      || case when fail_n = 1 then ' needs attention' else ' need attention' end
      || case when skip_n > 0 then ', ' || skip_n::text || ' not included' else '' end
      || '. Score ' || pct::text || '%.'
  end;

  select coalesce(jsonb_agg(item_row.obj order by item_row.sort_order, item_row.label), '[]'::jsonb)
    into items
  from (
    select i.sort_order, i.label,
      jsonb_build_object(
        'label', i.label,
        'section', coalesce(i.section, ''),
        'kind', i.kind,
        'unit', coalesce(i.unit, ''),
        'result', i.result,
        'number_value', i.number_value,
        'note', coalesce(i.note, ''),
        'photo_paths', coalesce((
          select jsonb_agg(p.storage_path order by p.created_at)
          from public.job_checklist_photos p
          where p.item_id = i.id
        ), '[]'::jsonb),
        'prior_result', null,
        'changed', false
      ) as obj
    from public.job_checklist_items i
    where i.checklist_id = c.id
  ) as item_row;

  select coalesce(jsonb_agg(jsonb_build_object('label', i.label, 'note', btrim(coalesce(i.note, ''))) order by i.sort_order, i.label), '[]'::jsonb)
    into steps
  from public.job_checklist_items i
  where i.checklist_id = c.id and i.result = 'Checked - Needs attention';

  snap := jsonb_build_object(
    'version', 1,
    'method', 'pass_over_answered_v1',
    'title', title,
    'scored_at', coalesce(c.submitted_at, now()),
    'score', jsonb_build_object(
      'method', 'pass_over_answered_v1',
      'pass', pass_n,
      'fail', fail_n,
      'skipped', skip_n,
      'answered', answered,
      'percent', pct
    ),
    'summary', summary,
    'prior', null,
    'items', items,
    'next_steps', steps
  );

  select id into existing from public.job_reports where checklist_id = c.id;
  if existing is null then
    insert into public.job_reports (
      owner_id, job_id, customer_id, checklist_id, template_id, title,
      score_percent, pass_count, answered_count, snapshot, storage_path, created_at
    ) values (
      c.owner_id, c.job_id, j.customer_id, c.id, c.template_id, title,
      pct, pass_n, answered, snap, '', coalesce(c.submitted_at, c.updated_at, now())
    )
    returning * into out;
  else
    update public.job_reports
       set title = title,
           score_percent = pct,
           pass_count = pass_n,
           answered_count = answered,
           snapshot = snap,
           template_id = c.template_id,
           customer_id = j.customer_id,
           job_id = c.job_id
     where id = existing
     returning * into out;
  end if;
  return out;
end $$;

revoke all on function public.save_checklist_report(uuid) from public, anon;
grant execute on function public.save_checklist_report(uuid) to authenticated, service_role;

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

-- A manager may reopen a checklist after the job is complete.
-- The Report Card stays until the next submit replaces it.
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

-- Submitted checklists, and completed jobs whose checklist was reopened after the answers were saved.
do $$
declare cid uuid;
begin
  for cid in
    select c.id
    from public.job_checklists c
    join public.jobs j on j.id = c.job_id
    where not exists (select 1 from public.job_reports r where r.checklist_id = c.id)
      and (
        c.status = 'submitted'
        or (
          j.status = 'completed'
          and exists (
            select 1 from public.job_checklist_items i
            where i.checklist_id = c.id and i.result is not null
          )
        )
      )
  loop
    perform public.save_checklist_report(cid);
  end loop;
end $$;
