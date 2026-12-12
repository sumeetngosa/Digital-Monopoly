# The Banking Unit — in what order

Seven phases, in dependency order. Phase 0 is an empty app that builds and deploys; every phase
after it has **exactly two lanes**, so neither developer ever waits on the other. Lane A is
**Dwight's** for the whole phase, Lane B is **Jim's**. One phase is one board in HQ — the tasks
themselves live in HQ and are never listed here.

Every lane table cites the `docs/project.md` sections that lane has to read. If a lane needs
something the other lane has not merged yet, the task description in HQ names the mock to use.

> **Product owner: leave Settings → Project → Export plan off.** It rewrites this file from HQ's
> boards and would throw away the phase notes below.

---

## Phase 0 — An empty app that builds and deploys

**Goal.** A deployed, signed-in-capable Next.js app with a database pipeline behind it and nothing
in it. The point is that every later phase starts from a green build and a working preview URL,
not from a setup afternoon.

**Keys needed.** `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY`, `CLERK_SECRET_KEY`,
`NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`,
`SUPABASE_ACCESS_TOKEN`, `SUPABASE_PROJECT_ID`. These are the **staging** values: one Supabase
project and one Clerk application, with production separated from them as in §4. The production
project is created in Phase 6 and does not exist during Phase 0, so no key here points at
production and no migration is ever applied to one. Names only — the product owner adds the
values, nobody on the team ever handles them.

| Lane | Includes | `project.md` |
|---|---|---|
| **A — Dwight** | Next.js 16 App Router, TypeScript strict, Tailwind v4, shadcn/ui installed; `lib/app-config.ts` with `APP_NAME`; a health page that renders `APP_NAME`; Clerk provider, sign-in route and `middleware.ts`; the Supabase server and browser clients; the Vercel project with preview deployments on every PR. | §3, §4, §6.1, §10, §11 |
| **B — Jim** | The Supabase **staging** project (production is created in Phase 6); Supabase CLI wired with `supabase/migrations`; one no-op migration proving the pipeline; `.env.example` with names and no values; the GitHub Actions workflow that lints, typechecks, tests and applies migrations to staging on a PR; the branch protection that requires it. | §3, §4, §9 (rules 18, 19), §11 |

**Done when** a pull request produces a preview URL that loads the health page and signs in with
Clerk; the same pull request shows green checks; the no-op migration is present in staging —
production does not exist yet, so nothing is applied to it; and no value of any key exists in the
repository.

---

## Phase 1 — The contract: schema, board data, shared types

**Goal.** The database and the shared types everything else is written against. This is the phase
where the files both lanes will need are created — so it is deliberately narrow, and the second
lane builds the design system, which depends on none of it.

**Keys needed.** None beyond Phase 0.

| Lane | Includes | `project.md` |
|---|---|---|
| **A — Dwight** | Every migration: the `board_set`, `game_status`, `player_status`, `space_kind` and `txn_kind` enums; `games`, `players`, `board_spaces`, `holdings`, `transactions`; the `player_balances` view with `security_invoker`; the `updated_at` trigger, the eight-player check and the money constraints; RLS enabled on every table with its policies; the RPCs for a two-sided payment, a collect batch and a bankruptcy. Then the seeded board data for **both** sets — 40 spaces each, US and UK, the same prices and the same rent table at the same index (§6.7) — and `lib/types.ts`, the shared contract. | §6.7, §7, §9 (rules 1–3, 5–6, 11, 20–21), §10 |
| **B — Jim** | The §13 design system: the token set in `app/globals.css`, the shadcn primitives restyled to it, the LCD balance component, the header with `APP_NAME` and the sound toggle, the restyled sign-in screen, and the card-slot and player-card components built against **plain props** — no shared types yet, and no import from `lib/types.ts`, which Lane A is still writing. Sound is a stub in this phase. | §6.1, §6.3, §6.10, §6.11, §13 |

**Done when** `supabase db reset` on a clean machine builds the whole schema and both board sets
with no manual step; a query as one Clerk user cannot see another's game; `lib/types.ts` describes
every table in §7; and every §13 token has exactly one definition in `globals.css`.

---

## Phase 2 — The table: games and players

**Goal.** A banker can create a game, add eight players and see the table. No money moves yet.

**Keys needed.** None beyond Phase 0.

| Lane | Includes | `project.md` |
|---|---|---|
| **A — Dwight** | The games and players routes of §8; `lib/games.ts`; creating a game in `setup`, adding, renaming, recolouring and removing players with the duplicate-name and eight-token refusals; starting a game — the holdings seeded for every ownable space, `setup` → `active`; `GET /api/games/[id]` returning everything the table needs, with balances from the view. | §6.2, §6.3, §7, §8, §9 (rules 1, 10, 21) |
| **B — Jim** | The screens: **Games** (list, empty state, resume), **New game** (name, board set with both sets shown as a price example each), **Setup** (add players, tokens, colours, starting balances, start button), and **The table** (player cards with balances and flags, the property ledger grouped by colour, buttons to Bank and History). Built against the shapes in the task description until Lane A's routes land, then wired. | §2 steps 2–6, §6.2, §6.3, §6.7, §6.11, §13 |

**Done when** the §2 steps 1–6 can be clicked end to end on a preview: create a game, add eight
players, start it, and see the table with every space unowned; a ninth player and a duplicate name
are refused in the UI with a readable reason; and reopening the game from another device shows the
same table.

---

## Phase 3 — The banking unit

**Goal.** Money moves. The four transactions of §2 steps 7–10, on the unit's own screen.

**Keys needed.** None beyond Phase 0.

| Lane | Includes | `project.md` |
|---|---|---|
| **A — Dwight** | `POST /api/games/[id]/transactions` and `POST /api/games/[id]/collect`; `lib/ledger.ts`; the `pay_in`, `pay_bank` and `pay_player` kinds; the collect batch — N debits and one credit in a single Postgres transaction; `lib/money.ts` parsing and formatting in minor units; idempotency keys; the amount limits and the negative-balance flag. | §2 steps 7–10, 15, §6.4, §6.5, §7, §8, §9 (rules 4, 7–9, 11, 23–24) |
| **B — Jim** | The bank screen: the card slot, the keypad, **PAY IN** / **PAY BANK** / **PAY ANOTHER PLAYER**, the payee step, the running total on a collect, the confirmation before a payment that goes below zero, the display showing the inserted card's balance, and the four sounds from §6.10 wired to the real events. | §2 steps 7–10, 15, §6.4, §6.10, §6.11, §13 |

**Done when** the §2 steps 7–10 each move the right money on a preview; a player's balance on their
card changes as the button is pressed; a double tap writes one transaction, not two; a collect
credits exactly the sum of its debits in one batch; and a payment that goes below zero warns first
and then leaves a flagged negative balance.

---

## Phase 4 — The property ledger and rent

**Goal.** Property is owned, built on, mortgaged, and rent is worked out by the app.

**Keys needed.** None beyond Phase 0.

| Lane | Includes | `project.md` |
|---|---|---|
| **A — Dwight** | `POST /api/games/[id]/holdings/[holdingId]` for buying; `POST /api/holdings/[id]` for building, selling, mortgaging and redeeming; `POST /api/games/[id]/rent`; `lib/rent.ts` and `lib/board.ts`; the legal-build rules; the version check on every holding write; and the unit tests that assert the rent for every space of both sets against the printed title deeds. | §2 steps 11–14, §6.7, §6.8, §7, §8, §9 (rules 4, 10, 12) |
| **B — Jim** | The ledger screen: all 40 spaces grouped by colour with owner, houses and mortgage state; the space detail with **Buy**, **Build house**, **Build hotel**, **Sell house**, **Mortgage** and **Redeem**, each disabled with its reason when illegal; and the **Charge rent** flow that shows how the amount was reached, asks for the dice total on a utility, and says so when a mortgaged space charges nothing. | §2 steps 11–14, §6.7, §6.8, §6.11, §13 |

**Done when** buying debits the printed price with nothing typed; an illegal build is refused in
the UI with its reason; a rent charge on a monopoly with no houses is doubled; a railroad rent
follows the count owned; a utility rent follows the dice total entered; and the rent unit tests
pass for all 80 spaces.

---

## Phase 5 — Bankruptcy, history and corrections

**Goal.** The end of a game, and the ability to fix a mistake without rewriting history.

**Keys needed.** None beyond Phase 0.

| Lane | Includes | `project.md` |
|---|---|---|
| **A — Dwight** | `POST /api/games/[id]/bankruptcy` — cash and every holding moved in one batch, the creditor or the bank, the player marked out; `POST /api/transactions/[id]/reverse` — the opposite entry, linked and once only, whole-batch for a batch; `PATCH /api/games/[id]` for ending a game and naming a winner; and every write policy re-checking `status = 'active'`. | §2 steps 16–17, §6.6, §6.9, §7, §8, §9 (rules 6, 11, 13, 21) |
| **B — Jim** | The **History** screen — a row per movement, filters by player and kind, batches collapsed with their net effect, reversals shown with the original struck through; the **Undo** button on the table; the **Bankrupt** dialog with its creditor choice and its confirmation of what will move; and the end-game flow with the winner and the read-only state afterwards. | §2 steps 16–17, §6.5, §6.6, §6.9, §6.11, §13 |

**Done when** a wrong amount can be undone and both balances return to their previous values with
both entries visible; declaring bankruptcy moves cash and every property in one step and greys the
player out; a bankrupt player cannot be charged again; and an ended game refuses every write in
the UI and in the API.

---

## Phase 6 — Production, and the last polish

**Goal.** The app live at a real URL, with a real game played on it. **Production goes live here
and nowhere else.**

**Keys needed.** The production values of every key in §11 — a production Clerk application and
the production Supabase project — plus `DATABASE_URL` for the release migration.

| Lane | Includes | `project.md` |
|---|---|---|
| **A — Dwight** | The last polish: the accessibility pass (keyboard reach, focus rings, contrast, 44 px targets), the 360 px and tablet layout pass, loading, empty and error states on every screen, and the Playwright test that walks the whole §2 click-path on a preview. | §2, §6.11, §9, §13 |
| **B — Jim** | The release: Vercel production environment and its keys, the production Clerk application, the README, and the runbook the product owner follows to apply the migrations to production. Jim prepares it and proves it on a preview; **the product owner applies it to production and deploys.** Then the smoke test of §2 on the live URL. | §4, §11, §12 |

**Done when** the production URL loads, a game can be created and played through the whole of §2
with real players, the production database holds only the migrations the team reviewed, the
Playwright test passes against a preview, and the product owner has a README that says how to
release the next change.

---

## Notes for whoever picks this up

- The two lanes of a phase never edit the same path. Where a lane needs a shape the other lane has
  not built, the HQ task description carries the mock — a lane never redefines a type that belongs
  in `lib/types.ts`.
- `lib/types.ts`, the schema and the RPCs belong to one task at a time, always the earlier one in
  the phase. Everything else can run in parallel.
- A task in review does not block the next task in its lane; the developer starts the next one and
  picks up review comments on the branch.
- Nothing in this file is a task. The tasks are in HQ, one board per phase, and only the phase
  being built has an active board.
