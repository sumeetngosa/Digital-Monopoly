-- The parts of Supabase's stack the migrations depend on, reconstructed for a
-- plain `postgres:17` container: the three API roles, Supabase's default
-- privileges for objects created in `public`, and `auth.jwt()` reading the claims
-- PostgREST puts in the request's settings.
--
-- Applied **before** the migrations, by `scripts/integration-test.sh`. This is
-- the seam the mocked route tests cannot see: with these in place the routes run
-- against real policies rather than a stub that always agrees with them.

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then
    create role anon nologin noinherit;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then
    create role authenticated nologin noinherit;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then
    create role service_role nologin noinherit bypassrls;
  end if;
end $$;

grant usage on schema public to anon, authenticated, service_role;

create schema if not exists auth;

-- Same shape as Supabase's: the JWT PostgREST puts in the request's settings.
create function auth.jwt() returns jsonb
language sql
stable
as $$
  select coalesce(
    nullif(current_setting('request.jwt.claims', true), ''),
    '{}'
  )::jsonb;
$$;

grant usage on schema auth to anon, authenticated, service_role;

-- Supabase grants every privilege on a new table in `public` to these roles and
-- lets RLS do the limiting. Set here so the migrations' revokes are exercised
-- against the same starting point.
alter default privileges in schema public
  grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public
  grant all on sequences to anon, authenticated, service_role;
alter default privileges in schema public
  grant execute on functions to anon, authenticated, service_role;
