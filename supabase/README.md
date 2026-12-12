# Database

The schema lives in `migrations/` and nowhere else. There is no hand-run SQL step
and no schema edited in the Supabase dashboard, in either project (CLAUDE.md,
Database rules).

```
supabase/
  config.toml    local stack configuration — CLI-version coupled, see below
  migrations/    the only home for schema — one file per change
  seed.sql       local data only, loaded by `db reset`, never pushed
```

## Local

```sh
supabase start                  # local Postgres, Auth and Studio (needs Docker)
supabase db reset               # drop, replay every migration, then seed
supabase migration new <name>   # add a migration
```

`db reset` replays migrations in filename order and then loads `seed.sql`. If that
succeeds on a clean machine, the migrations are complete — nothing was applied by
hand (plan.md, Phase 1 Done when).

## Staging

CI applies migrations, not a person (§4):

```sh
scripts/db-push.sh <project-ref>
```

`.github/workflows/ci.yml` runs that against the **staging** project on every pull
request, so the preview deployment has the columns it needs. It is the only path
a migration takes to a hosted database. Production is applied once, by the
product owner, in Phase 6.

`scripts/db-push.sh` needs `SUPABASE_ACCESS_TOKEN` only. With no database
password the Supabase CLI mints a temporary login role over the pooler, so no
password secret is stored anywhere (§11 names no such variable).

## Rules every migration follows

- Additive and forward-only: add, backfill, then stop using the old thing in a
  later migration. The deployed version keeps working while one runs.
- Never edit a migration that has been applied anywhere. Add another one.
- Board data is seeded by a migration, so every environment has the same prices.
- A schema change carries its migration in the same PR as the code that needs it.

## config.toml

Key names are tied to the Supabase CLI version — v3 renamed `[inbucket]` to
`[local_smtp]`, and a config written for v2 is rejected by v3 rather than
warned about. The CI workflow pins a CLI version; match it locally and
regenerate this file with `supabase init` rather than editing key names by hand.
