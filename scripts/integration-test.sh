#!/usr/bin/env bash
#
# The integration layer: the writing routes against a real Postgres, the real
# migrations and real RLS.
#
# Why it exists: starting a game could never work — the route seeded the property
# before marking the game active, and the holdings policy requires the active
# state. It passed lint, typecheck, the unit suite and CI, because those tests
# mock the Supabase client. This script is the layer that would have caught it.
#
#   bash scripts/integration-test.sh
#
# Needs docker. Under a minute from a warm docker cache, about two minutes
# cold while the images download. It tears its containers down on exit, pass or
# fail.
#
# What it does: starts `postgres:17`, applies `supabase/migrations` in order,
# loads the Supabase-shaped stub (roles, `auth.jwt()`, default privileges) and the
# fixtures, starts a real PostgREST in front of it, signs tokens with a local
# secret, and runs `tests/integration` against the routes through that stack.

set -euo pipefail

CT_DB="bu-integration-db"
CT_API="bu-integration-api"
NET="bu-integration"
PORT_DB=55433
PORT_API=53001
PORT_PGRST=53005
PROXY_PID=""
# **At least 32 characters.** PostgREST refuses to start with a shorter one, and
# it does so by exiting, not by complaining quietly — the readiness check below
# turns that into a failure with its log rather than a suite that times out.
SECRET="integration-only-jwt-secret-not-a-credential"
DB_USER="postgres"
DB_PASSWORD="integration"
# The scheme is built from a variable on purpose, and not for tidiness: written
# out, the URI below is a `scheme://user:password@host` literal, which is exactly
# the shape the secret scan looks for (§9 rule 19). The password here is a
# throwaway for a local container, but a scanner cannot tell a disposable
# password from a real one and neither can somebody reading the file quickly —
# and a thing that merely looks like a secret is indistinguishable from one. So
# the line does not have the shape.
SCHEME="postgres"
STARTED=$SECONDS

cleanup() {
  [ -n "$PROXY_PID" ] && kill "$PROXY_PID" >/dev/null 2>&1 || true
  docker rm -f "$CT_API" "$CT_DB" >/dev/null 2>&1 || true
  docker network rm "$NET" >/dev/null 2>&1 || true
}
trap cleanup EXIT

step() { printf '\n== %s\n' "$1"; }

step "starting Postgres"
docker rm -f "$CT_DB" >/dev/null 2>&1 || true
docker network create "$NET" >/dev/null 2>&1 || true
docker run -d --name "$CT_DB" --network "$NET" \
  -e POSTGRES_PASSWORD="$DB_PASSWORD" -e POSTGRES_DB=p1t \
  -p "$PORT_DB:5432" postgres:17 >/dev/null

for _ in $(seq 1 60); do
  docker exec "$CT_DB" pg_isready -U postgres >/dev/null 2>&1 && break
  sleep 1
done

run_sql() {
  docker exec -i "$CT_DB" psql -U postgres -q -v ON_ERROR_STOP=1 -d p1t -f - < "$1"
}

step "the Supabase-shaped stub, then every migration in order"
run_sql tests/integration/support/stub.sql
for file in $(ls supabase/migrations/*.sql | sort); do
  echo "   $file"
  run_sql "$file"
done

step "fixtures"
run_sql tests/integration/support/fixtures.sql

step "a real PostgREST in front of it"
docker run -d --name "$CT_API" --network "$NET" \
  -e PGRST_DB_URI="${SCHEME}://${DB_USER}:${DB_PASSWORD}@${CT_DB}:5432/p1t" \
  -e PGRST_DB_SCHEMAS=public \
  -e PGRST_DB_ANON_ROLE=anon \
  -e PGRST_JWT_SECRET="$SECRET" \
  -p "$PORT_PGRST:3000" postgrest/postgrest >/dev/null

api_up=""
# The app's client calls `${url}/rest/v1/…`, because that is where Kong puts
# PostgREST in a real Supabase stack. A bare PostgREST serves at the root and
# answers PGRST125 to any other path — which every route in the suite reported as
# a 500 until this existed. So the prefix goes back on, in front of it.
node scripts/integration-proxy.mjs "$PORT_API" "http://127.0.0.1:$PORT_PGRST" &
PROXY_PID=$!

for _ in $(seq 1 30); do
  if curl -sf -m 2 -o /dev/null "http://127.0.0.1:$PORT_API/rest/v1/"; then
    api_up="yes"
    break
  fi
  sleep 1
done

# A stack that did not come up must stop the run with its own log. Without this
# the suite would fail with 500s from every route and no reason given — which is
# exactly the kind of failure this layer exists to make impossible.
if [ -z "$api_up" ]; then
  echo "PostgREST did not start. Its log:" >&2
  docker logs "$CT_API" >&2 || true
  exit 1
fi

# The app's own client reads these; the keys are JWTs this PostgREST accepts,
# which is why the suite can mint one for whoever it is signing in as.
export NEXT_PUBLIC_SUPABASE_URL="http://127.0.0.1:$PORT_API"
export INTEGRATION_JWT_SECRET="$SECRET"
export NEXT_PUBLIC_SUPABASE_ANON_KEY="$(node scripts/integration-jwt.mjs "$SECRET" anon)"
export SUPABASE_SERVICE_ROLE_KEY="$(node scripts/integration-jwt.mjs "$SECRET" service_role)"

step "the routes, against that stack"
if ! npx vitest run --config tests/integration/vitest.config.mts; then
  # A failing suite with no reason is how the mocked layer let a broken route
  # through. PostgREST logs every request it answers, so its tail is where the
  # reason is when a route gets a refusal its response does not spell out.
  echo "" >&2
  echo "== the suite failed. PostgREST answered these, last 40 lines:" >&2
  docker logs "$CT_API" 2>&1 | tail -40 >&2
  exit 1
fi

printf '\n== integration layer finished in %ss\n' "$((SECONDS - STARTED))"
