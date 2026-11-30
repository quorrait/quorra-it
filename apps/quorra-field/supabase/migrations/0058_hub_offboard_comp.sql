-- Hub: offboard a business (30 days view and export, then deleted) and comp a business for a set time.
alter table public.subscriptions add column if not exists comped_until timestamptz;
alter table public.subscriptions add column if not exists offboarded_at timestamptz;
