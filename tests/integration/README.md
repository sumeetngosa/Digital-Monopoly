# The integration layer

**The routes that write, against a real Postgres with the real migrations and
RLS.** This layer exists because of a specific failure: starting a game could
never work — the route seeded the property *before* marking the game active, and
the holdings policy requires the active state — and it passed lint, typecheck, the
whole unit suite and CI. It was found by the product owner clicking it.

The unit tests mock the Supabase client, so RLS was never exercised. **A handler
can return `{ data: … }` about a write the database refused, and nothing in that
suite could tell.** Here the database is real, and every assertion reads it back.

## Running it

```bash
bash scripts/integration-test.sh
```

Needs docker. **About 40 seconds warm, under a minute warm and about two minutes cold** (two image pulls:
`postgres:17` and `postgrest/postgrest`). It starts its own containers, applies
every migration in `supabase/migrations` in order, loads a Supabase-shaped stub
and the fixtures, puts a real PostgREST in front, and tears the whole thing down
on exit, pass or fail. CI runs it in the `integration` job.

The unit suite is untouched and still runs with `npm run test` — no docker, a few
seconds.

## Which layer catches what

**Do not collapse these.** They overlap in coverage and not in what they can see.

| | `tests/unit` — mocked | `tests/integration` — real |
|---|---|---|
| **Runs** | the handler, with Clerk and the Supabase client mocked | the handler **unmodified**, the app's own client, a real PostgREST, real policies |
| **Asserts** | what the handler decides and sends: which end each kind writes, which argument reaches the function, which SQLSTATE becomes which status | what the **database did**: the rows written, the status changed, the balances moved, and the refusal's code |
| **Catches** | a wrong argument, a wrong message, a wrong code, a rule broken in `lib/` | a policy that refuses the write, a trigger's refusal, a function's own guard, a shape the API cannot answer |
| **Blind to** | everything about the database — the schema, the policies, the triggers | nothing about the data; it is slow, and it fakes the identity |
| **Cost** | ~5s for the whole suite | ~40s warm, ~2min cold, and it needs docker |
| **Runs when** | every save, and in CI's `checks` job | before a PR that touches a route or a migration, and in CI's `integration` job |

The **refusals** are the point of the second layer, not a bonus: a layer that only
proved the happy path would have passed on the broken code too, had the seeding
happened to be allowed.

## What is faked, and what is not

**Faked: the identity.** Clerk's `auth()` is replaced, because minting a real
session needs a browser. The suite signs its own HS256 tokens with the local
PostgREST's secret — a stand-in for Clerk's, valid only inside these containers.

**Real: everything downstream of it.** The app's `lib/supabase/server.ts`, the
token it carries, the policies, the triggers, the functions, the view. The
service-role client used to read the results back is real too, and it is a test
tool: it bypasses RLS on purpose, which is what makes it able to see a write the
caller could not.

## The support files

- `support/stub.sql` — the three API roles, Supabase's default privileges, and
  `auth.jwt()` reading `request.jwt.claims`. Applied **before** the migrations.
- `support/fixtures.sql` — one active game with a full table of eight, and one
  setup game belonging to the other banker.
- `vitest.config.mts` — its own config, so `npm run test` never needs docker.
