-- Good / Better / Best templates, one row per job type (for example "Water heater").
-- A matching template is used when the price book has no option group for that job.
-- It is used instead of the area price guide. Prices on the template are the business's own.
-- Not applied from this repo. Run it in Supabase after merge. No edge function change.

create table public.tier_templates (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default public.account_id() references auth.users (id) on delete cascade,
  job_type text not null,
  tiers jsonb not null,
  created_at timestamptz not null default now(),
  constraint tier_templates_job_type_len check (char_length(btrim(job_type)) between 1 and 80),
  constraint tier_templates_tiers_size check (octet_length(tiers::text) <= 40000),
  constraint tier_templates_tiers_shape check (
    jsonb_typeof(tiers) = 'array'
    and jsonb_array_length(tiers) = 3
    and tiers->0->>'id' = 'good'
    and tiers->1->>'id' = 'better'
    and tiers->2->>'id' = 'best'
    and jsonb_typeof(tiers->0->'items') = 'array'
    and jsonb_typeof(tiers->1->'items') = 'array'
    and jsonb_typeof(tiers->2->'items') = 'array'
  )
);

comment on table public.tier_templates is
  'Good, Better, and Best line items for one job type. Price book option groups win when they match. This wins over the area price guide.';

create unique index tier_templates_owner_job_uidx
  on public.tier_templates (owner_id, lower(btrim(job_type)));
create index tier_templates_owner_id_idx on public.tier_templates (owner_id);

alter table public.tier_templates enable row level security;

-- Estimates need these rows. Writing them stays on the templates screen.
create policy "read tier_templates" on public.tier_templates
  for select to authenticated
  using (
    owner_id = (select public.account_id())
    and (select public.billing_can_read())
    and (select public.can_any(array['templates', 'estimates']))
  );

create policy "insert tier_templates" on public.tier_templates
  for insert to authenticated
  with check (
    owner_id = (select public.account_id())
    and (select public.billing_ok())
    and (select public.can_feature('templates'))
  );

create policy "update tier_templates" on public.tier_templates
  for update to authenticated
  using (
    owner_id = (select public.account_id())
    and (select public.billing_ok())
    and (select public.can_feature('templates'))
  )
  with check (
    owner_id = (select public.account_id())
    and (select public.billing_ok())
    and (select public.can_feature('templates'))
  );

create policy "delete tier_templates" on public.tier_templates
  for delete to authenticated
  using (
    owner_id = (select public.account_id())
    and (select public.billing_ok())
    and (select public.can_feature('templates'))
  );

revoke all on table public.tier_templates from public, anon, authenticated;
grant select, insert, update, delete on table public.tier_templates to authenticated;
grant select, insert, update, delete on table public.tier_templates to service_role;

do $$
begin
  if to_regprocedure('public.log_change()') is not null then
    execute 'drop trigger if exists log_change on public.tier_templates';
    execute 'create trigger log_change after insert or update or delete on public.tier_templates for each row execute function public.log_change()';
  end if;
end $$;

notify pgrst, 'reload schema';
