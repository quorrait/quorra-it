-- save_checklist_report is security definer. It must not write another business's Report Card.
-- A signed-in caller has to own the checklist. service_role is unchanged.
-- The app never calls this directly. submit_job_checklist calls it as the function owner,
-- after it has already required owner_id = account_id().
-- Apply after 0082. Do not run this from the app.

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
  if auth.role() is distinct from 'service_role'
     and c.owner_id is distinct from public.account_id() then
    raise exception 'checklist not found';
  end if;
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

revoke all on function public.save_checklist_report(uuid) from public, anon, authenticated;
grant execute on function public.save_checklist_report(uuid) to service_role;
