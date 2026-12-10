-- Short public link for Manage my plan: quorradispatch.com/p/sierra-valley.
-- The long manage.html?k= link keeps working. The slug is unique, optional, and the contractor can change it.
-- Reserved words match RESERVED_PORTAL_SLUGS in supabase/functions/_shared/managePlan.ts and public/brand.js.
-- Not applied from this repo. Run it in Supabase before redeploying manage-plan, portal-view, quote-view, and stripe-webhook.

alter table public.business
  add column if not exists portal_slug text;

comment on column public.business.portal_slug is
  'Public short name for the Manage my plan page (/p/this-value). Null when the contractor has not set one.';

alter table public.business
  drop constraint if exists business_portal_slug_format;

alter table public.business
  add constraint business_portal_slug_format check (
    portal_slug is null
    or (
      char_length(portal_slug) between 3 and 40
      and portal_slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'
      and portal_slug not in (
        'about', 'account', 'admin', 'api', 'app', 'assets', 'auth', 'billing', 'blog', 'cdn',
        'contact', 'customers', 'dashboard', 'demo', 'dispatch', 'email', 'estimates', 'favicon',
        'field', 'field-test', 'help', 'hub', 'index', 'invoices', 'jobs', 'lead', 'legal', 'login',
        'logo', 'mail', 'manage', 'media', 'memberships', 'null', 'p', 'plans', 'portal', 'pricing',
        'privacy', 'public', 'quote', 'quorra', 'quorra-dispatch', 'robots', 'security', 'settings',
        'signup', 'sitemap', 'start', 'static', 'status', 'stripe', 'support', 'team', 'terms', 'test',
        'webhook', 'webhooks', 'www'
      )
    )
  );

create unique index if not exists business_portal_slug_uidx on public.business (portal_slug);

grant update (portal_slug) on public.business to authenticated;

-- The website form already reads this function. portal_slug lets its "Manage your plan" link use the short URL.
create or replace function public.lead_form_config(p_key text) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('name', name, 'form', lead_form, 'portal_slug', portal_slug)
  from public.business where lead_key = p_key
$$;

revoke all on function public.lead_form_config(text) from public;
grant execute on function public.lead_form_config(text) to anon, authenticated;
