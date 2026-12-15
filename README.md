# The Banking Unit

A web app that replaces the electronic Banking Unit from Monopoly: it keeps every player's
balance, the four transactions, the property ledger and rent — so the banker presses a button
instead of doing arithmetic, and the table argues about the game instead of about change.

The app's name is **`APP_NAME`** in [`lib/app-config.ts`](lib/app-config.ts). Every screen, title
and header reads it from there; never write the name into a page.

## Stack

Next.js 16 (App Router, TypeScript strict) · Tailwind CSS v4 · shadcn/ui restyled to the §13
tokens · Clerk for the banker's sign-in · Supabase Postgres with Row Level Security · SQL
migrations in `supabase/migrations` · Vitest for rules and money · Playwright for the §2
click-path · Vercel for previews and the single live deployment.

## Run it locally

Prerequisites: Node 20+, npm, Docker, and the [Supabase CLI](https://supabase.com/docs/guides/cli).

1. **Set the variable names from §11.** Copy `.env.example` to `.env.local` and fill in the values
   from the Clerk and Supabase dashboards — or, in an HQ sandbox, use the app variables HQ already
   exports. The names are:

   - `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY`
   - `CLERK_SECRET_KEY`
   - `CLERK_WEBHOOK_SECRET`
   - `NEXT_PUBLIC_SUPABASE_URL`
   - `NEXT_PUBLIC_SUPABASE_ANON_KEY`
   - `SUPABASE_SERVICE_ROLE_KEY`

   `.env*` is gitignored except `.env.example`, which holds names and no values. Never commit a
   value (§9 rule 19), and never put the service-role key in a browser bundle.

2. **Start the local database.** `supabase start` brings up Postgres, Auth, Studio and the local
   stack API. `supabase db reset` rebuilds it from `supabase/migrations` — the schema exists only
   there, never in a dashboard.

3. **Run the app.** `npm run dev` and open <http://localhost:3000>.

## Commands

| Command | What it does |
|---|---|
| `npm run dev` | Local dev server against the local Supabase stack |
| `npm run lint` | ESLint |
| `npm run typecheck` | `tsc --noEmit` |
| `npm run test` | Vitest unit tests (money, rent, ledger, screens) |
| `npm run test:e2e` | Playwright, the §2 click-path (the Phase 6 test; see `docs/plan.md`) |
| `npm run build` | The production build |
| `npm start` | Serve the production build locally |
| `supabase start` | The local Postgres, Auth and Studio |
| `supabase db reset` | Rebuild local from `supabase/migrations` + seed |
| `supabase migration new <name>` | A new migration file in `supabase/migrations` |
| `supabase db push` | Apply migrations to the linked project — see the warning below |

**The shared Supabase project is production for this release** (§4). CI applies
`supabase/migrations` to it on every pull request; that is the release migration. Do **not** run
`supabase db push` by hand against it, never run `supabase db reset --linked`, and never edit
schema in the dashboard. Migrations are additive and forward-only, and a change to an existing
table or column needs the product owner's approval.

## The three documents

- [`docs/project.md`](docs/project.md) — the contract: the what, the data model, the rules. If the
  code and the document disagree, the document wins and the code is the bug.
- [`docs/plan.md`](docs/plan.md) — the phases and the two lanes of each.
- [`CLAUDE.md`](CLAUDE.md) — how we work: checks before a PR, reviews, database and security rules.
- [`docs/release.md`](docs/release.md) — the release runbook the product owner follows.

## Rules a contributor must keep

- **Money is a whole number of minor units** (cents or pence) everywhere: `bigint` in Postgres,
  a plain number in TypeScript. No `float`, no `parseFloat` on money. Format only at the edge, with
  [`lib/money.ts`](lib/money.ts) — a `toFixed`, an `Intl.NumberFormat` or a `£`/`$` literal
  anywhere else is a review failure.
- **The ledger is append-only.** `transactions` has no update and no delete; a correction is a new
  `reversal` row that links to the original, and the original stays visible.
- **Balances are never stored.** A player's balance is the `player_balances` view over the ledger.
- **The shared types are [`lib/types.ts`](lib/types.ts).** Import them; never redefine a row, a body
  or an enum, and never widen one with a cast to dodge a mismatch.
- **Rules live in `lib/`:** money in `lib/money.ts`, rent in `lib/rent.ts`, the board in
  `lib/board.ts`, the ledger in `lib/ledger.ts`. A rule in a component cannot be applied by the
  server, so it belongs in `lib/`.
- **The server owns the numbers.** Prices, house costs, rents and amounts are read from
  `board_spaces` and computed on the server; the client sends ids, a keyed amount and nothing else.
- **§13 tokens only.** Colours, fonts and radii come from the tokens in `app/globals.css`; a hex
  colour in a component is a review failure. Meaning is never carried by colour alone.
- **Render text as text.** Player names and memos are React text, never HTML.
- **Every table has RLS**, every policy compares the row's game to the signed-in banker, and every
  write is scoped to the caller's game.
- **Before a PR:** `npm run lint`, `npm run typecheck`, `npm run test` and `npm run build` all pass.
  Add `npm run test:e2e` when the change touches the §2 click-path.

## Where things are

- `app/(app)/` — the signed-in screens: Games, the table, the bank unit, the property ledger,
  History, Setup.
- `app/api/` — the §8 route handlers; every one checks the session and the game's host.
- `components/` — one concern each, kebab-case; `components/ui/` is the restyled primitives.
- `lib/` — the shared rules, types, money and Supabase clients.
- `supabase/migrations/` — the schema, the RPCs and the seeded board data.
- `tests/unit/` — Vitest; `tests/integration/` — route and RLS checks.
