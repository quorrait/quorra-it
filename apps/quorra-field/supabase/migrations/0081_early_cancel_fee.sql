-- Early-cancellation fee for a monthly minimum term.
-- none (default) keeps customer cancel blocked until the term ends.
-- flat or remaining is copied onto the membership at checkout.
-- Later plan edits do not change members who already joined.
-- Apply after 0080. Do not run this from the app.

alter table public.membership_plans
  add column if not exists early_cancel_mode text not null default 'none',
  add column if not exists early_cancel_flat_cents int;

alter table public.membership_plans drop constraint if exists membership_plans_early_cancel;
alter table public.membership_plans add constraint membership_plans_early_cancel
  check (
    early_cancel_mode in ('none', 'flat', 'remaining')
    and (
      early_cancel_mode <> 'flat'
      or (early_cancel_flat_cents is not null and early_cancel_flat_cents >= 50)
    )
  );

comment on column public.membership_plans.early_cancel_mode is
  'Customer early cancel during a minimum term: none blocks cancel, flat charges early_cancel_flat_cents, remaining charges months left times the monthly price.';
comment on column public.membership_plans.early_cancel_flat_cents is
  'Flat early-cancel fee in cents. Used only when early_cancel_mode is flat.';

alter table public.memberships
  add column if not exists early_cancel_mode text not null default 'none',
  add column if not exists early_cancel_flat_cents int;

alter table public.memberships drop constraint if exists memberships_early_cancel;
alter table public.memberships add constraint memberships_early_cancel
  check (
    early_cancel_mode in ('none', 'flat', 'remaining')
    and (
      early_cancel_mode <> 'flat'
      or (early_cancel_flat_cents is not null and early_cancel_flat_cents >= 50)
    )
  );

comment on column public.memberships.early_cancel_mode is
  'Snapshot of the plan fee at checkout. Customer cancel uses this, not the plan''s current setting.';
comment on column public.memberships.early_cancel_flat_cents is
  'Snapshot of the flat fee at checkout. Null unless early_cancel_mode is flat.';

-- Clients cannot invent a fee. The membership edge function sets the snapshot.
create or replace function public.guard_membership_term()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if current_user in ('authenticated', 'anon') then
    if tg_op = 'INSERT' then
      new.minimum_term_ends_at := null;
      new.early_cancel_mode := 'none';
      new.early_cancel_flat_cents := null;
    else
      if new.minimum_term_ends_at is distinct from old.minimum_term_ends_at then
        new.minimum_term_ends_at := old.minimum_term_ends_at;
      end if;
      if new.early_cancel_mode is distinct from old.early_cancel_mode then
        new.early_cancel_mode := old.early_cancel_mode;
      end if;
      if new.early_cancel_flat_cents is distinct from old.early_cancel_flat_cents then
        new.early_cancel_flat_cents := old.early_cancel_flat_cents;
      end if;
    end if;
  end if;
  return new;
end $$;

alter table public.membership_payments
  add column if not exists kind text not null default 'renewal';

alter table public.membership_payments drop constraint if exists membership_payments_kind;
alter table public.membership_payments add constraint membership_payments_kind
  check (kind in ('renewal', 'early_cancel'));

comment on column public.membership_payments.kind is
  'renewal is a subscription invoice. early_cancel is the off-session fee charged to leave a minimum term.';
