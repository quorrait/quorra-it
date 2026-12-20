-- Membership / Care Plan options offered on an estimate.
-- The contractor picks from existing membership_plans. The customer sees those
-- plans on the quote page and can join. Empty offered_plan_ids keeps today's quote.
-- memberships is already an Essentials feature in plan_allows (0070).
-- Not applied from this repo. Run it in Supabase before redeploying quote-view,
-- membership-checkout, and portal-view.

alter table public.estimates
  add column if not exists offered_plan_ids jsonb not null default '[]'::jsonb;

comment on column public.estimates.offered_plan_ids is
  'Up to 8 membership_plans ids offered with this quote, as a JSON array of uuid strings. Empty means no plan is offered.';

create or replace function public.offered_plan_ids_ok(p jsonb) returns boolean
language plpgsql
stable
set search_path = public
as $$
declare
  el jsonb;
  n int := 0;
  seen text[] := '{}';
  id text;
begin
  if p is null or jsonb_typeof(p) <> 'array' then
    return false;
  end if;
  if jsonb_array_length(p) > 8 then
    return false;
  end if;
  for el in select value from jsonb_array_elements(p)
  loop
    n := n + 1;
    if jsonb_typeof(el) <> 'string' then
      return false;
    end if;
    id := el #>> '{}';
    if id !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' then
      return false;
    end if;
    if id = any (seen) then
      return false;
    end if;
    seen := seen || id;
  end loop;
  return true;
end $$;

alter table public.estimates
  drop constraint if exists estimates_offered_plan_ids_ok;

alter table public.estimates
  add constraint estimates_offered_plan_ids_ok check (public.offered_plan_ids_ok(offered_plan_ids));

-- Writing a non-empty offer requires Essentials (memberships). Each id must be
-- one of this business's membership plans. Clearing the list, or leaving it
-- unchanged, does not re-check the plan gate.
create or replace function public.guard_estimate_offered_plans() returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  plan_id uuid;
begin
  if new.offered_plan_ids is null then
    new.offered_plan_ids := '[]'::jsonb;
  end if;
  if tg_op = 'UPDATE' and new.offered_plan_ids is not distinct from old.offered_plan_ids then
    return new;
  end if;
  if jsonb_typeof(new.offered_plan_ids) <> 'array' or jsonb_array_length(new.offered_plan_ids) = 0 then
    return new;
  end if;
  if not public.plan_allows(new.owner_id, 'memberships') then
    raise exception 'Memberships are on the Essentials plan.';
  end if;
  for plan_id in
    select (value #>> '{}')::uuid from jsonb_array_elements(new.offered_plan_ids)
  loop
    if not exists (
      select 1 from public.membership_plans p
      where p.id = plan_id and p.owner_id = new.owner_id
    ) then
      raise exception 'Offer a membership plan from this business.';
    end if;
  end loop;
  return new;
end $$;

revoke all on function public.guard_estimate_offered_plans() from public, anon, authenticated;

drop trigger if exists estimates_offer_plans on public.estimates;
create trigger estimates_offer_plans
  before insert or update of offered_plan_ids on public.estimates
  for each row execute function public.guard_estimate_offered_plans();
