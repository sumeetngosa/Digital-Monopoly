# Release runbook

For the product owner. This is the whole release, in order, for **one environment**: production
reuses the staging Clerk application and Supabase project (decision of 2026-12-15). There are no
separate production accounts and no separate production database.

Never write a value of any variable into this file, a commit, a message or a task. Names only.

## 1. Put the §11 values in Vercel's Production scope

In Vercel → the project → Settings → Environment Variables, the **Production** scope holds the
same six values as Preview:

- `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY`
- `CLERK_SECRET_KEY`
- `CLERK_WEBHOOK_SECRET`
- `NEXT_PUBLIC_SUPABASE_URL`
- `NEXT_PUBLIC_SUPABASE_ANON_KEY`
- `SUPABASE_SERVICE_ROLE_KEY`

The two `NEXT_PUBLIC_` values are readable by anyone using the app; everything else is server-only.
There is no separate production set to create — these are the staging values, reused by decision.

## 2. Allow the production URL in Clerk

In the existing Clerk application (the same one Preview uses), add the production domain to the
**allowed origins** and the **redirect URLs**, so sign-in returns to the live app rather than to
`localhost` or a preview.

## 3. Migrations need no release step

CI applies `supabase/migrations` to the shared Supabase project on every pull request, and that
project **is** production for this release. So:

- there is **no separate production migration** and nothing to apply by hand;
- check the pull request's CI migration step is green before deploying;
- never edit schema in the Supabase dashboard, and never run `supabase db push` by hand.

A mistake in a migration is corrected by a new forward migration, never by editing one that ran.

## 4. Deploy `main`

In Vercel → Deployments, deploy the current `main` (or promote its production build). Confirm the
production domain answers.

## 5. Play the live smoke test

On the live URL, as the banker:

1. Sign in.
2. Create a game, choosing US ($) or UK (£).
3. Add two players.
4. Start the game.
5. **Pay bank** once (e.g. a tax), **pay in** once (e.g. a card payout), and **pay another player**
   once.
6. Buy a property from the ledger.
7. Charge rent on an owned space (a utility asks for the dice total).
8. End the game, naming the winner.
9. Open **History** and read the movements.

The table, the ledger and History must all agree, and the balances must be the ledger's.

## 6. If something is wrong

In Vercel → Deployments, promote the **previous** production deployment again. That restores the
last good app. The database is forward-only: fix a bad migration with a new one, not by rolling
the shared project back.

## Notes

- Previews and the live app share the same games. Preview URLs are SSO-locked to the team, but
  anything typed into a preview reaches the live database — so only ever put a display name in a
  game (§9 rule 23).
- A developer never deploys production, and never applies a migration to the shared project by
  hand. The owner does the deploy; CI does the migrations.
