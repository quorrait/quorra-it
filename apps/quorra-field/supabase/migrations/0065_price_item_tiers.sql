-- Optional Good / Better / Best grouping on price book items.
-- Blank means the item is not part of an option group. Estimates still price
-- without these columns. Not applied from this repo. Run it in Supabase after merge.

alter table public.price_items add column if not exists tier_group text;
alter table public.price_items add column if not exists tier_rank integer;

alter table public.price_items drop constraint if exists price_items_tier_rank_check;
alter table public.price_items add constraint price_items_tier_rank_check
  check (tier_rank is null or tier_rank between 1 and 3);

comment on column public.price_items.tier_group is 'Optional family. Items with the same group can fill Good, Better and Best on an estimate.';
comment on column public.price_items.tier_rank is '1 Good, 2 Better, 3 Best. Null when the item has no level.';

notify pgrst, 'reload schema';
