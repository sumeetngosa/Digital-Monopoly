# CLAUDE.md — how we work on The Banking Unit

A web app that replaces the electronic Banking Unit from Monopoly: player balances, the four
transactions, the property ledger and rent. Read `docs/project.md` first — it is the contract, and
every section of it is numbered (`§6.4`, `§9`) so a task can point at one.

- `docs/project.md` — what we build. The what, the data model, the rules.
- `docs/plan.md` — the phases and the two lanes of each.
- `CLAUDE.md` — this file. How we work.

**The app name is `APP_NAME` in `lib/app-config.ts`.** Every screen, title, header and message
reads it from there. A page that contains the literal string is a review failure.

**The shared types are `lib/types.ts`.** Row shapes, enums, request and response bodies, defined
once. Import them; never redefine them, never declare a local copy, never widen one with a cast to
get around a mismatch — fix the contract instead, in a task that owns it.

## Docs

- `docs/project.md` is the contract. If the code and the document disagree, the document wins and
  the disagreement is a bug in the code — unless the product owner changed the document.
- Change `docs/project.md` only with the product owner's approval, and only as part of the task
  that needs it.
- A task's description names the `§` sections to read. Read them before writing code, not after.
- Never write a task into `docs/plan.md`; tasks live in HQ. Never let HQ export over it.

## How to talk to the product owner

- One question at a time, only when the answer changes what you build. Never ask what
  `docs/project.md` already answers.
- Report in the product owner's language: money, buttons, the table. "A player can go negative and
  their card is flagged" — not "the ledger permits a negative balance".
- When you finish a task, say what changed, what you checked, and what you could not check. Three
  lines. No walls of text, no apology.
- If you are blocked, say so immediately with the one thing that would unblock you. Do not sit on
  a blocker until the end of the task.
- Never put a secret's value in a message, a file, a PR or a task. Name the variable.

## Before you open a PR

All of these must pass, on your branch, before the PR is opened:

```
npm run lint
npm run typecheck
npm run test          # Vitest: money, rent, ledger
npm run build
```

- If the change touches the click-path of §2, run `npm run test:e2e` as well.
- One task, one branch, one PR. Keep the PR small enough to review in one sitting.
- The PR body says which `§` sections it implements, and lists the **Done when** line from the task
  and how you checked it. Paste the failing output if something fails; never claim a check you did
  not run.
- A PR that changes the schema carries its migration in `supabase/migrations`, and the migration is
  additive and forward-only.
- Do not merge your own PR. The product owner merges.

## Checking your change on a Vercel preview

- Every PR gets its own preview URL. Open it and click the flow yourself before you ask for review.
- The preview talks to the **staging** database, which is a different Supabase project from
  production. If a migration is in your PR, wait for the CI step that applies it to staging to
  finish before you test the preview — otherwise the preview is running against the old schema.
- Play a real game on the preview: create it, add two players, start it, move some money. A screen
  that renders is not a feature that works.
- If the preview is broken but local is fine, it is almost always an environment variable missing
  from the preview environment. Check the names in §11 before debugging the code.
- Never point a preview, a local run or a test at the production database.
- **A preview URL is behind Vercel SSO, so nobody on this team can open one from a sandbox** — the
  request comes back as a login redirect, not the app. The check a developer runs is a **local
  render**, and it is the one that matters for anything visual: Clerk draws its screens in the
  browser, so they are not in the server's HTML and no unit test can see them.

  ```
  npm run dev
  chromium --headless --no-sandbox --disable-gpu --virtual-time-budget=8000 \
    --window-size=1280,900 --screenshot=after-1280.png http://localhost:3000/sign-in
  chromium --headless --no-sandbox --disable-gpu --virtual-time-budget=8000 \
    --window-size=360,900 --screenshot=after-360.png http://localhost:3000/sign-in
  ```

  Take both widths — §13's one-handed phone is 360 px — and look at the pictures. A structural test
  cannot see a stylesheet: a test asserting "exactly one panel" passed on a screen showing two
  cards. The preview itself stays the owner's to open.

## When you must stop and ask

Ask the product owner before you do any of these. They are not judgement calls:

- **Any change to the shared contract**: `lib/types.ts`, an API request or response shape, the
  meaning of a `txn_kind`, or the currency or minor-unit convention.
- **Any change to an existing table or column** — renaming, retyping, dropping, or changing a
  constraint or a default. Adding a new nullable column or a new table is fine within your task.
- Any change to a rule in §9, or a rule in §9 you cannot satisfy.
- Any change to a number in §5, or anything that costs money or leaves the free tier.
- Anything that touches production: a production migration, a production environment variable, a
  production deploy. Developers never do these; the product owner does.
- A change to the look in §13, or a new colour, font or sound that is not a token in it.
- Deleting history: the ledger is append-only, so a correction is a reversal, never a delete. If
  someone asks for a delete, ask first.
- Anything that would store personal data about a player beyond the display name typed at the
  table.

## Reviews and your next task

- A reviewer writes to you on the PR. Answer every comment: fix it, or say why not, in a reply.
  Never resolve a comment by silently pushing a change.
- If you rewrite a branch under review — a rebase, or any force-push — say so on the PR as you do
  it. The diff the reviewer already read has changed, and a green check does not tell them that.
- While your task is in review, start your next task. Do not wait for the merge.
- If the review asks for a change to the shared contract, that is a stop-and-ask: bring it to the
  lead before you push.
- Before you start a task, pull `main` and branch from it. If the task needs work from the other
  lane that is not merged yet, use the mock named in the task description and swap it for the real
  call once that PR lands.
- Never edit a file outside the `files` list of your task. If you need to, message the lead.

## Database rules

- The schema exists only in `supabase/migrations/*.sql`. Never edit schema in the Supabase
  dashboard, in either project.
- Migrations are forward-only and additive: add, backfill, then stop using the old thing in a
  later migration. Never edit a migration that has been applied anywhere.
- Board data is seeded by a migration, not by hand and not at runtime.
- **Balances are never stored.** A player's balance is `player_balances`, a view over the
  append-only `transactions` table. There is no balance column to update.
- **`transactions` is append-only.** No update, no delete, for anybody. A correction is a
  `reversal` row that links to the original.
- Every multi-row money movement — a two-sided payment, a collect, a bankruptcy — is one Postgres
  transaction through an RPC. All of the rows or none of them.
- Every amount is a `bigint` in minor units. No `float`, no `numeric` without scale, no
  `parseFloat` on money. Format only at the edge, with `lib/money.ts`.
- Every table has RLS enabled, and every policy compares the row's game to the signed-in banker.
  A table added without RLS is a review failure.
- A view is created with `security_invoker = true`.
- Writes that change a holding send the `version` they read; a stale version is a `409`, never a
  silent overwrite.

## Security rules

These are the §9 rules a PR may never break. In the imperative:

- Check the session in every route handler before touching the database. Never rely on
  `middleware.ts` alone.
- Scope every query to the caller's game. Never trust an id from the request to imply permission.
- Never trust a price, a rent, a house cost or a balance from the client. Read them from
  `board_spaces` and compute rent on the server.
- Never expose `SUPABASE_SERVICE_ROLE_KEY` to the browser: no `NEXT_PUBLIC_` prefix, no client
  import, no place in a response.
- Never build SQL by string concatenation. Use `supabase-js` or parameterised RPC arguments.
- Never render a player's name as HTML. React text only, never `dangerouslySetInnerHTML`.
- Require an idempotency key on every write, unique per game, so a double tap cannot move money
  twice.
- Reject any amount that is not a positive integer of minor units, above 1,000,000.00, or not a
  whole minor unit.
- Re-check inside the transaction that the game is `active` and the player is not `bankrupt`.
- Verify the Svix signature on the Clerk webhook.
- Keep secrets in environment variables, never in the repository. `.env*` stays gitignored except
  `.env.example`, which holds names and no values.
- Store a display name and nothing else about a player. No email, no phone, no address.
- Log ids, codes and timings. Never a whole request body, a balance or a name.

## Code conventions

- Next.js App Router, TypeScript strict, no `any` and no non-null assertion on a database result.
- Server components read; route handlers and server actions write. A client component never talks
  to Supabase directly.
- Every route handler returns `{ data }` or `{ error: { code, message } }`, with the status codes
  in §8. The message is written for the person at the table.
- Rules live in `lib/`: money in `lib/money.ts`, rent in `lib/rent.ts`, board in `lib/board.ts`,
  ledger in `lib/ledger.ts`. A rule that exists in a component instead of a `lib` file is a bug —
  the server has to be able to apply it too.
- Money is formatted in exactly one place. A `toFixed`, a `Intl.NumberFormat` or a `£`/`$` literal
  anywhere else is a review failure.
- Components are in `components/`, one concern each, named in kebab-case. Screens are in `app/`.
- Tailwind classes come from the §13 tokens. A hex colour in a component is a review failure.
- Every action has a disabled state with its reason, a loading state and a failure state. A button
  that can be pressed twice is a bug.
- Meaning is never carried by colour alone. Sound is never the only feedback.
- Comment the why, not the what. The code says what.

## Commands

```
npm run dev              # local, against the local Supabase stack
npm run lint             # ESLint
npm run typecheck        # tsc --noEmit
npm run test             # Vitest unit tests
npm run test:e2e         # Playwright, the §2 click-path
npm run build            # the production build

supabase start           # the local Postgres, Auth and Studio
supabase db reset        # rebuild local from supabase/migrations + seed
supabase migration new <name>   # a new migration file
supabase db push         # apply migrations to the linked (staging) project
```

Never run `supabase db push` against production. Never run `supabase db reset --linked`.
