-- End-of-job questions follow the job.
-- Report Card left is required only when this job has a checklist that builds a Report Card.
-- Care Plan offered is required only when the customer is not an active member.
-- If neither applies, a required closeout does not block completion.
-- Apply after 0079. Do not run this from the app.

create or replace function public.job_closeout_block_reason(
  p_owner_id uuid,
  p_job_id uuid,
  p_customer_id uuid,
  p_job_type_id uuid,
  p_card boolean,
  p_offered boolean
) returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  ask_on boolean;
  ask_required boolean;
  ask_card boolean;
  ask_plan boolean;
begin
  select coalesce(b.visit_closeout_enabled, true), coalesce(b.visit_closeout_required, false)
    into ask_on, ask_required
  from public.business b
  where b.owner_id = p_owner_id;
  if not coalesce(ask_on, true) or not coalesce(ask_required, false) then
    return null;
  end if;

  ask_card := exists (
    select 1 from public.job_reports r
    where r.job_id = p_job_id and r.owner_id = p_owner_id
  ) or exists (
    select 1 from public.job_checklists c
    where c.job_id = p_job_id and c.owner_id = p_owner_id and c.item_count > 0
  ) or exists (
    select 1
    from public.checklist_templates t
    join public.checklist_template_items i on i.template_id = t.id
    where t.job_type_id = p_job_type_id and t.owner_id = p_owner_id
  );

  ask_plan := p_customer_id is not null and not exists (
    select 1 from public.memberships m
    where m.customer_id = p_customer_id
      and m.owner_id = p_owner_id
      and m.status = 'active'
  );

  if ask_card and p_card is null and ask_plan and p_offered is null then
    return 'Answer Report Card left and Care Plan offered before completing this job.';
  end if;
  if ask_card and p_card is null then
    return 'Answer Report Card left before completing this job.';
  end if;
  if ask_plan and p_offered is null then
    return 'Answer Care Plan offered before completing this job.';
  end if;
  return null;
end $$;

revoke all on function public.job_closeout_block_reason(uuid, uuid, uuid, uuid, boolean, boolean) from public, anon;
grant execute on function public.job_closeout_block_reason(uuid, uuid, uuid, uuid, boolean, boolean) to authenticated, service_role;

create or replace function public.jobs_apply_type_and_gate()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  reason text;
begin
  if new.job_type_id is not null and not exists (
    select 1 from public.job_types t where t.id = new.job_type_id and t.owner_id = new.owner_id
  ) then
    raise exception 'job type does not belong to this account';
  end if;

  if tg_op = 'INSERT' and new.job_type_id is null and new.status in ('scheduled', 'in_progress') and btrim(new.title) <> '' then
    select t.id into new.job_type_id
    from public.job_types t
    where t.owner_id = new.owner_id
      and t.active
      and lower(btrim(t.name)) = lower(btrim(new.title))
    limit 1;
  end if;

  if new.status = 'completed' and (tg_op = 'INSERT' or old.status is distinct from 'completed') then
    if tg_op = 'UPDATE' then
      reason := public.job_checklist_block_reason(new.id);
      if reason is not null then raise exception '%', reason; end if;
      reason := public.job_closeout_block_reason(
        new.owner_id, new.id, new.customer_id, new.job_type_id, new.report_card_left, new.care_plan_offered
      );
      if reason is not null then raise exception '%', reason; end if;
    end if;
  end if;
  return new;
end $$;

revoke all on function public.jobs_apply_type_and_gate() from public, anon;
grant execute on function public.jobs_apply_type_and_gate() to authenticated;

create or replace function public.mark_invoice_paid() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  inv public.invoices;
  paid bigint;
  reason text;
  card_left boolean;
  plan_offered boolean;
  job_status text;
  job_owner uuid;
  job_customer uuid;
  job_type uuid;
begin
  select * into inv from public.invoices where id = new.invoice_id;
  select coalesce(sum(amount_cents), 0) into paid from public.payments where invoice_id = new.invoice_id;
  if inv.status <> 'void' and paid >= public.invoice_total_cents(inv) then
    update public.invoices set status = 'paid' where id = inv.id;
    if inv.job_id is not null then
      reason := public.job_checklist_block_reason(inv.job_id);
      select j.status, j.owner_id, j.customer_id, j.job_type_id, j.report_card_left, j.care_plan_offered
        into job_status, job_owner, job_customer, job_type, card_left, plan_offered
      from public.jobs j
      where j.id = inv.job_id;
      if reason is null
         and job_status is distinct from 'canceled'
         and public.job_closeout_block_reason(job_owner, inv.job_id, job_customer, job_type, card_left, plan_offered) is null then
        update public.jobs set status = 'completed' where id = inv.job_id and status <> 'canceled';
        update public.leads set stage = 'completed' where job_id = inv.job_id and stage = 'work_order';
      end if;
    end if;
  end if;
  return null;
end $$;

revoke all on function public.mark_invoice_paid() from public, anon, authenticated;
