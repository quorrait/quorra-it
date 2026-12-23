-- Remove unused starter "Care Plan - Yearly Visit" job types.
-- Not applied from this repo. Run it in Supabase after 0085.
-- The app never inserts this type on its own. Import stays a button.
-- This only deletes a matching unused starter row. A type that is on a job,
-- a membership yearly visit, a started checklist, a saved report, or the
-- online booking service list is left alone. A checklist whose items were
-- edited is also left alone.

create or replace function public.care_plan_yearly_example_labels()
returns text[]
language sql
immutable
set search_path = public
as $$
  select array[
    'Main shutoff valve',
    'Water pressure',
    'Water heater age',
    'Water heater condition / TPR valve',
    'Fixtures and faucets',
    'Toilets',
    'Visible supply lines',
    'Drains',
    'Hose bibs',
    'Sump or ejector pump if present'
  ];
$$;

revoke all on function public.care_plan_yearly_example_labels() from public, anon, authenticated;

do $$
declare
  rec record;
  labels text[];
  booking jsonb;
  picked jsonb;
begin
  if to_regclass('public.job_types') is null then
    return;
  end if;

  for rec in
    select t.id, t.owner_id, t.name
    from public.job_types t
    where lower(btrim(t.name)) = 'care plan - yearly visit'
  loop
    if exists (select 1 from public.jobs j where j.job_type_id = rec.id) then
      continue;
    end if;

    if to_regclass('public.membership_plans') is not null
       and exists (select 1 from public.membership_plans p where p.visit_job_type_id = rec.id) then
      continue;
    end if;

    if to_regclass('public.membership_visits') is not null
       and exists (
         select 1
         from public.membership_visits v
         join public.jobs j on j.id = v.job_id
         where j.job_type_id = rec.id
       ) then
      continue;
    end if;

    if to_regclass('public.job_checklists') is not null
       and exists (
         select 1
         from public.job_checklists c
         join public.checklist_templates tpl on tpl.id = c.template_id
         where tpl.job_type_id = rec.id
       ) then
      continue;
    end if;

    if to_regclass('public.job_checklists') is not null
       and exists (
         select 1
         from public.job_checklists c
         join public.jobs j on j.id = c.job_id
         where j.job_type_id = rec.id
       ) then
      continue;
    end if;

    if to_regclass('public.job_reports') is not null
       and exists (
         select 1
         from public.job_reports r
         left join public.jobs j on j.id = r.job_id
         left join public.checklist_templates tpl on tpl.id = r.template_id
         where j.job_type_id = rec.id or tpl.job_type_id = rec.id
       ) then
      continue;
    end if;

    if exists (
      select 1 from information_schema.columns
      where table_schema = 'public' and table_name = 'business' and column_name = 'online_booking'
    ) then
      select b.online_booking into booking from public.business b where b.owner_id = rec.owner_id;
      picked := coalesce(booking->'job_type_ids', '[]'::jsonb);
      if jsonb_typeof(picked) = 'array' and picked ? rec.id::text then
        continue;
      end if;
    end if;

    select coalesce(array_agg(i.label order by i.sort_order, i.label), '{}')
      into labels
    from public.checklist_templates tpl
    join public.checklist_template_items i on i.template_id = tpl.id
    where tpl.job_type_id = rec.id;

    if coalesce(array_length(labels, 1), 0) > 0
       and labels is distinct from public.care_plan_yearly_example_labels() then
      continue;
    end if;

    delete from public.job_types where id = rec.id;
  end loop;
end $$;
