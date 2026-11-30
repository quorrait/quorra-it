-- Quo (formerly OpenPhone) texting. The API key is encrypted by the quo-connect
-- edge function before it is stored. This table has no client policies, and
-- anon/authenticated have no grants, so the key cannot be read from the app.
-- Signed-in users learn only whether a number is connected, via quo_public_status().
-- Not applied from this repo. Run it in Supabase before deploying quo-connect
-- and send-customer-text.
-- Quo is available on every plan. Texting a customer was already on Basic.

create table if not exists public.business_quo (
  owner_id uuid primary key references auth.users (id) on delete cascade,
  api_key_enc text not null,
  phone_number_id text,
  phone_number text,
  connected_at timestamptz,
  updated_at timestamptz not null default now()
);

alter table public.business_quo enable row level security;
revoke all on table public.business_quo from public, anon, authenticated;
grant all on table public.business_quo to service_role;

comment on table public.business_quo is 'Quo API key (encrypted) and the business number texts are sent from. Service role only.';
comment on column public.business_quo.api_key_enc is 'AES-GCM ciphertext of the Quo API key. The key is QUO_KEY_SECRET on the edge functions, not stored here.';

-- Connected number for the signed-in business. The API key is not in this result.
create or replace function public.quo_public_status()
returns table (phone_number text, phone_number_id text, connected_at timestamptz)
language sql
stable
security definer
set search_path = public
as $$
  select q.phone_number, q.phone_number_id, q.connected_at
  from public.business_quo q
  where q.owner_id = public.account_id()
    and q.connected_at is not null
    and q.phone_number is not null
    and q.phone_number_id is not null
$$;

revoke all on function public.quo_public_status() from public, anon;
grant execute on function public.quo_public_status() to authenticated, service_role;

-- Which provider sent a logged text. Email rows leave this null.
alter table public.message_log add column if not exists provider text;
alter table public.message_log drop constraint if exists message_log_provider_chk;
alter table public.message_log add constraint message_log_provider_chk check (provider is null or provider in ('quo', 'twilio'));
