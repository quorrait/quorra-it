-- Reload the API cache so the signed-in app can read quo_public_status().
-- 0062 created the function. A SQL apply does not always refresh PostgREST on its own,
-- and a missed reload makes the Integrations card stay on "Set up" after Quo connects.
-- Safe to re-run.

grant execute on function public.quo_public_status() to authenticated, service_role;
notify pgrst, 'reload schema';
