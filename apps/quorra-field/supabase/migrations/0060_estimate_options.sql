-- Good / Better / Best estimate options. `tiers` holds up to three priced options;
-- when the customer (or staff) picks one, `chosen_tier` is set and `items` becomes that option.
alter table public.estimates add column if not exists tiers jsonb;
alter table public.estimates add column if not exists chosen_tier text;
