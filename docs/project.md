# The Banking Unit — what we build

A web app that replaces the electronic Banking Unit that ships with Monopoly. It keeps every
player's money and every property in one place, so the banker presses a button instead of doing
arithmetic, and the table argues about the game instead of about change.

The board, the dice, the tokens on the table and the Chance and Community Chest cards stay real.
This app is the plastic unit, its card slot, its buttons and its green display — plus the title
deeds, which the physical unit does not have.

**App name:** `The Banking Unit`. Every screen reads it from the `APP_NAME` constant in
`lib/app-config.ts` (§10). No page hardcodes the name.

---

## §1 Users

| User | Who they are | What they do | Where |
|---|---|---|---|
| **The Banker** (host) | The one person at the table who owns the device and has an account. In the physical game this is the banker; here it is whoever set the game up. | Signs in with Clerk. Creates the game, picks the board set, adds the other players, starts the game. Operates the unit for every transaction. Buys and sells property and houses on a player's behalf. Declares bankruptcy. Ends the game and names the winner. Resumes the game after the app is closed. | The shared device on the table, signed in. |
| **The Player** (guest) | Everyone else at the table. **No account, no sign-up, no email.** | Is added by name and given a token and a colour. When the device is handed to them, taps their own card, checks the amount on screen, and presses the button themselves. Can see every other player's balance, every property and the whole ledger — the physical game is public information. | The same shared device, passed around. Not signed in; their taps are made under the banker's session. |
| **The Returning Banker** | The banker, later, on a different device. | Signs in with Clerk, opens the game list, resumes the game exactly where it was left, and carries on from §2 step 6. | Any device with a browser. |

There is no third kind of user. Nobody else can reach a game (§9).

---

## §2 Core flow

The whole product is this click-path. **When every numbered step works on a preview deployment,
the product is done.** Steps 1–5 are setup, 6–15 are a game night, 16–17 are the end.

1. The banker opens the app and lands on a sign-in screen with the app name and one Clerk
   sign-in button. No other route is reachable while signed out.
2. The banker signs in and lands on **Games**: a list of their past games (name, board set,
   player count, last played) and a **New game** button. Empty state explains what the app is in
   one sentence.
3. The banker taps **New game**, types a name ("Christmas 2026"), picks the board set —
   **US** ($, Mediterranean Avenue → Boardwalk) or **UK** (£, Old Kent Road → Mayfair) — and
   confirms. The app creates the game with all 40 spaces and 2–8 empty player slots.
4. The banker adds players: name (max 24 characters), token, colour. The app refuses a duplicate
   name inside one game and refuses a ninth player. The starting balance shows as 1500 and can be
   changed before the game starts.
5. The banker taps **Start game**. The app creates one holding row per ownable space, all
   unowned, and the game moves from `setup` to `active`. The table appears.
6. **The table** shows every player as a card: token, name, balance in large green digits, and
   flags for "negative" and "bankrupt". Below it, the property ledger: every space grouped by
   colour, showing the owner, the houses and the mortgage state. A **Bank** button opens the
   keypad. A **History** button opens the ledger.
7. **To pay the bank** (buy a property, tax, get out of jail, a card): tap the player's card →
   the keypad opens → key in the amount → press **PAY BANK**. The balance drops immediately and
   a ledger row is written.
8. **To receive from the bank** (sell houses, mortgage, a card pays out): tap the card → key in
   the amount → press **PAY IN**. The balance rises.
9. **To pay another player** (rent, buying a property from them): tap the paying player's card →
   key in the amount → press **PAY ANOTHER PLAYER** → the app asks which player is being paid →
   tap the receiving player's card → press **PAY IN**. One ledger row, written atomically,
   carrying both ends: the payer debited and the payee credited by the same row.
10. **To collect from several players** (a birthday, a card that charges everyone): tap **Collect**,
    then for each paying player tap their card, key in the amount and press **PAY ANOTHER PLAYER**.
    The unit shows the running total it has accumulated. When the last payer is done, tap the
    collecting player's card and press **PAY IN** once: one ledger row per payer is written
    together in a single batch, each carrying the collector as its other end, so the collector is
    credited the whole accumulated amount.
11. **To buy a property**: tap the space in the ledger → **Buy for $260** → choose the buyer →
    the price is debited from the buyer and the space becomes theirs. The price comes from the
    board data, never from the screen (§9).
12. **To charge rent**: a player lands on an owned space → tap the space → **Charge rent** →
    the app shows the amount and how it worked it out ("Park Place, 2 houses, $500") → choose the
    payer → confirm. For a utility the app asks for the dice total first, because rent is 4× the
    roll (10× if the owner holds both). For a mortgaged space it says rent is not due. No rent is
    ever keyed in by hand.
13. **To build**: tap an owned space → **Build house** (disabled unless building is legal: even
    building across the group, none mortgaged, four houses or fewer) → the house cost is debited
    and the space shows one more house. **Build hotel** replaces four houses with a hotel.
    **Sell house** credits back half the house cost.
14. **To mortgage**: tap an owned space with no houses → **Mortgage** credits the mortgage value
    and marks the space mortgaged. **Redeem** debits the mortgage value plus 10% interest. A
    mortgaged space pays no rent.
15. **When a payment takes a player below zero**: the unit does not block it. It shows the
    shortfall in red ("$120 short — balance will be −$120") and asks the banker to confirm. On
    confirm the payment goes through, the balance goes negative and the player's card carries a
    red **negative** flag until they mortgage or sell something.
16. **When a player cannot recover**: the banker taps **Bankrupt** on their card, picks the
    creditor — another player, or the bank — and confirms. In one recorded operation the player's
    cash is transferred (a negative balance becomes a debt the creditor absorbs), every space they
    own moves to the creditor with its houses, and the player is marked bankrupt and out. Their
    card stays on the table, greyed, with their final position in history.
17. **When the game ends**: the banker taps **End game** and names the winner. The game becomes
    `ended`, the table freezes, and it stays readable in **Games** → the game → **History**
    forever, with the full ledger and the final property map.

---

## §3 Stack

Every tool below is usable on its free tier, and none of them needs a card.

| Layer | Tool | Why this one |
|---|---|---|
| Framework | **Next.js 16, App Router, TypeScript, strict** | Server routes hold the rules; the browser only renders. One deploy target. |
| Hosting | **Vercel, Hobby plan** | Free, and gives every PR its own preview URL, which is how we check work (§4). |
| Auth | **Clerk** | Only the banker needs an account. Clerk gives sign-in, session and a stable user id in an afternoon, and its free tier covers 10,000 monthly users — far more than a table of eight. |
| Database | **Supabase Postgres** | Money and property need real constraints and real transactions, and rent has to be computed with the ledger written atomically. Postgres gives both. Supabase's free tier is 500 MB and two projects, which is exactly what §4 needs. |
| DB access | **`@supabase/supabase-js` with Row Level Security** | Every read and write goes through RLS keyed to the signed-in banker, so a bug in a route cannot leak another table's game (§9). |
| Styling | **Tailwind CSS v4** | The look in §13 is a small set of tokens; Tailwind keeps them in one place. |
| Components | **shadcn/ui** (copy-in) | Dialog, sheet and button primitives without a runtime dependency, restyled to §13. |
| Sound | **Web Audio API, generated in code** | The unit beeps — "Boom!", "Kerr-Ching!". Synthesised tones mean no audio files, no licensing and no downloads. |
| Migrations | **Supabase CLI**, SQL files in `supabase/migrations` | Schema is reviewed like code and applied by CI, never by hand in a dashboard (§4). |
| Tests | **Vitest** (rules and money) and **Playwright** (the §2 click-path) | Rent, bankruptcy and negative balances are arithmetic; they get unit tests. The click-path gets one end-to-end test. |
| Repo and CI | **GitHub + GitHub Actions** | Free minutes; runs the checks that must pass before a PR (CLAUDE.md). |

No paid tier is planned: there is no billing code, no pricing page and no usage metering (§5).

---

## §4 Environments

| Environment | Where it runs | Database | Who deploys |
|---|---|---|---|
| **Local** | `localhost:3000`, `npm run dev` | Supabase local stack via `supabase start` (Docker), migrated from `supabase/migrations` | Any developer, any time. |
| **Preview** | One Vercel preview deployment per pull request, built from that branch | The **staging** Supabase project — the second free project, schema identical to production, its own fake data | Automatic on every push to a PR branch. |
| **Production** | Vercel production, built from `main` | The **staging** Supabase project — one project serves preview and production for this release, by the product owner's decision (2026-12-15) | The product owner, once, in the last phase (plan.md Phase 6). No developer ever deploys production. |

**Database rules.**

- The schema lives only in `supabase/migrations/*.sql`. It is never edited in the Supabase
  dashboard, in either project.
- A PR that adds a migration may apply it to **staging** automatically (CI does this on the PR
  branch) so the preview deployment has the columns it needs.
- A migration reaches **production** only when the product owner applies it during the release in
  the last phase. Nobody else runs a migration against production.
- Migrations are additive and forward-only: add a column, backfill, then stop using the old one in
  a later migration. Never edit an applied migration.
- Preview and local never point at the production database, and no production data is ever copied
  into preview. A preview game is a fake game.
- Board data (the 40 spaces of each set, §6.7) is seeded by a migration, not by hand, so every
  environment has the same prices.
- **One environment for this release.** Production uses the same Clerk application and Supabase project as preview. There is no separate production database; CI's staging migration is the release migration. Preview URLs are SSO-locked to the team, but a preview reads and writes the same games as the live app, so never put anything beyond a display name in it (§9 rule 23).

---

## §5 Plans

**There is one plan: free. There is no paid tier, no billing, no subscription and no pricing page.**
Nothing in the app is gated, because there is nothing to sell — it is a tabletop aid for a game
night, and every tool in §3 runs on a free tier.

The only limits are the ones that keep the data sane. They are the same for everyone.

| Limit | Value | Why |
|---|---|---|
| Players in one game | 8 | The board supports eight tokens; a ninth has no piece. |
| Games per host | 200 | Guards the free tier's 500 MB; far beyond a lifetime of game nights. |
| Transactions in one game | 5,000 | A long game is a few hundred. At 5,000 the app warns and suggests starting a new game. |
| Amount in one transaction | 1 to 1,000,000.00 | Catches a slipped key on the keypad before it becomes a debt (§9). |
| Name length | 24 characters | Fits the card without wrapping. |

---

## §6 Features

Each feature is a table. Every table ends in **Done when** — something a person can click or run.

### §6.1 Sign-in and the app shell

| | |
|---|---|
| **What** | Clerk sign-in, a signed-in header with the app name, the banker's name and a sign-out, and a route guard. |
| **Where** | `app/layout.tsx`, `app/(app)/*`, `middleware.ts` |
| **Behaviour** | Signed out, every route redirects to the sign-in screen. Signed in, the header shows `APP_NAME` from `lib/app-config.ts`. The sign-in screen is the §13 look, not Clerk's default. |
| **Depends on** | §3 Clerk, §11 keys |

**Done when** opening any URL signed out lands on the sign-in screen; signing in lands on
**Games**; signing out returns to the sign-in screen; no page contains the string "The Banking
Unit" except through `APP_NAME`.

### §6.2 Games — create, list, resume, end

| | |
|---|---|
| **What** | Create a game, list past games, open one, rename it, end it and name a winner, delete an empty one. |
| **Where** | `app/(app)/games/*`, `app/api/games/*`, `lib/games.ts` |
| **Behaviour** | Create takes a name and a board set (§6.7) and starts the game in `setup`. Starting it (`POST /api/games/[id]` with `status: "active"`) creates one holding per ownable space and locks the player list. Ending it (`status: "ended"`, `winnerPlayerId`) freezes every write for that game. The list is ordered by last activity and shows name, board set, player count, status. |
| **Depends on** | §6.1, §7 |

**Done when** a banker can create a game, close the browser, sign in on another device, see it in
the list and reopen it with every balance and property exactly as left; and an ended game refuses
every write with a clear message.

### §6.3 Players and cards

| | |
|---|---|
| **What** | Add, rename, recolour and remove players; the card that represents each one. |
| **Where** | `app/(app)/games/[id]/players/*`, `app/api/games/[id]/players`, `app/api/players/[id]`, `components/player-card.tsx` |
| **Behaviour** | Name (≤24), token (the eight classic tokens) and colour. Duplicate names inside one game are refused. The eighth player fills the table; a ninth is refused with "the board has eight tokens". A player with any ledger entry cannot be deleted — the ledger is append-only (§9). Before the game starts, the starting balance (default 1500) can be edited per player. The card shows token, name, balance, and the `negative` and `bankrupt` flags. |
| **Depends on** | §6.2, §7 |

**Done when** eight players can be added and named, a duplicate name and a ninth player are both
refused with a readable message, a player can be renamed and recoloured, and a player with history
cannot be deleted.

**The eight tokens**, the modern set: top hat, thimble, boot, battleship, racecar, dog, cat and
wheelbarrow. One per player, and unique inside a game (§7).

### §6.4 The banking unit — the four transactions

| | |
|---|---|
| **What** | The card slot, the keypad and the three buttons, and the four ways money moves. |
| **Where** | `app/(app)/games/[id]/bank/*`, `components/keypad.tsx`, `components/card-slot.tsx`, `app/api/games/[id]/transactions`, `app/api/games/[id]/collect`, `lib/money.ts` |
| **Behaviour** | The card slot is the player picker: tap a card to "insert" it, the display shows that player's balance, the keypad takes the amount, and **PAY IN**, **PAY BANK** and **PAY ANOTHER PLAYER** do what §2 steps 7–10 say. Paying a player asks for the payee second. Collect accumulates a running total across several payers and credits it once, in one batch. Every write carries an idempotency key so a double tap cannot charge twice (§9). Amounts are integers in minor units — never floating point. |
| **Depends on** | §6.3, §7, §9 |

**Done when** the four flows of §2 steps 7–10 each move the right amount between the right
accounts, the balance on the card changes as the button is pressed, a second tap on the same
button does not move money twice, and the collect flow credits the collector exactly the sum of
the debits in one batch.

### §6.5 The ledger and history

| | |
|---|---|
| **What** | Every movement of money, readable, filterable, and never editable. |
| **Where** | `app/(app)/games/[id]/history/*`, `components/ledger.tsx`, `lib/ledger.ts` |
| **Behaviour** | A row per movement: when, what kind, who paid, who received, how much, and the running balance of the player whose card is being viewed. Filter by player and by kind. Batches (a collect, a bankruptcy) show as one collapsible group with the net effect. The ledger is the source of truth: a balance is always the sum of the ledger, never a stored number that can drift (§7). |
| **Depends on** | §6.4, §7 |

**Done when** after any sequence of transactions the sum of a player's ledger rows plus their
starting balance equals the balance on their card, and the ledger can be filtered to one player
and read top to bottom.

### §6.6 Correcting a mistake

| | |
|---|---|
| **What** | Reversing a wrong entry without deleting history. |
| **Where** | `app/api/transactions/[id]/reverse`, `components/ledger.tsx` |
| **Behaviour** | The banker can reverse any single transaction from the ledger, or the last one from the table with an **Undo** button. Reversing writes a new entry that is the exact opposite and links to the original; the original stays visible, struck through. A transaction can be reversed once, and a reversal cannot itself be reversed. Reversing a batch reverses the whole batch. |
| **Depends on** | §6.5 |

**Done when** a wrong amount is entered, the banker presses Undo, both balances return to what
they were, and the history shows the original struck through and the reversal beneath it.

### §6.7 The property ledger

| | |
|---|---|
| **What** | The 40 spaces of the chosen board, who owns each, its houses and its mortgage state. |
| **Where** | `supabase/migrations/*_board_data.sql`, `lib/board.ts`, `app/(app)/games/[id]/ledger/*`, `app/api/games/[id]/holdings/[holdingId]/*`, `app/api/holdings/[id]` |
| **Behaviour** | Both standard sets ship as seeded static data: **US** ($, Mediterranean Avenue → Boardwalk) and **UK** (£, Old Kent Road → Mayfair). Both use the same prices, the same rent table and the same house costs — the two editions are positionally identical, only the names differ, so one rent table serves both. The host picks the set when creating the game (§6.2) and it cannot change afterwards. The ledger shows all 40 spaces grouped by colour: owner, houses, mortgaged, and the price. **Buy** debits the price from the buyer and assigns the space. **Build house**, **Build hotel**, **Sell house**, **Mortgage** and **Redeem** (§2 steps 13–14) each debit or credit the board's own numbers and update the space. Buying is refused on a space already owned, and building is refused unless it is legal (even building across the group, nothing in the group mortgaged, four houses or fewer). |
| **Depends on** | §6.2, §7 |

**Done when** a game created on the US set shows Mediterranean Avenue at $60 and Boardwalk at
$400, a game on the UK set shows Old Kent Road at £60 and Mayfair at £400, buying debits the
printed price with no amount typed, and an illegal build (uneven, or on a mortgaged group) is
refused with the reason.

### §6.8 Rent

| | |
|---|---|
| **What** | Rent worked out by the app, never keyed in. |
| **Where** | `lib/rent.ts`, `app/api/games/[id]/rent`, `components/charge-rent.tsx` |
| **Behaviour** | Streets: the rent table by houses (0–4, then hotel), **doubled on unimproved lots when the owner holds every space in the colour group and none of them is mortgaged**. Railroads: 25 / 50 / 100 / 200 by how many the owner holds. Utilities: 4× the dice total, or 10× if the owner holds both — so the app asks for the dice total and nothing else. A mortgaged space charges nothing. The screen always shows how the amount was reached before it is confirmed. |
| **Depends on** | §6.7 |

**Done when** a unit test proves the rent for every space of both sets against the printed title
deeds, a doubled monopoly rent is charged with no houses, a railroad rent follows the count
owned, a utility rent follows the dice total entered, and a mortgaged space charges nothing.

### §6.9 Bankruptcy and the end of the game

| | |
|---|---|
| **What** | A player going out, and the game finishing. |
| **Where** | `app/api/games/[id]/bankruptcy`, `components/bankrupt-dialog.tsx`, `app/api/games/[id]` |
| **Behaviour** | Bankruptcy is one atomic operation: the banker picks the player and the creditor (another player, or the bank). Cash moves — a negative balance is a debt the creditor absorbs — every space moves to the creditor with its houses, and the player is marked bankrupt. If the creditor is the bank, the spaces become unowned and the houses are simply gone. Houses on transferred property are kept, not sold. A bankrupt player cannot transact again. The game can be ended by the banker with a named winner; ended games are read-only and stay in the list. |
| **Depends on** | §6.7, §6.5 |

**Done when** declaring bankruptcy moves the cash and every space in one step, the ledger shows it
as one batch, the player is greyed out and can no longer be charged, and ending the game with a
winner makes every screen read-only.

### §6.10 The unit's voice

| | |
|---|---|
| **What** | The beeps the physical unit makes, and the feedback that goes with them. |
| **Where** | `lib/sound.ts`, `components/sound-toggle.tsx` |
| **Behaviour** | A short rising tone on a pay-in, a flat confirm on a payment, a longer "Kerr-Ching" on a collect, an error buzz on a refused action. Synthesised with the Web Audio API — no audio files. A mute toggle in the header, remembered in `localStorage`, and sound never starts before the user's first tap. Every sound has a visual equivalent: the balance digits and a status line, so the app works with the sound off (§13). |
| **Depends on** | §6.4 |

**Done when** each of the four flows makes its sound, the toggle silences all of them and survives
a reload, and every message that has a sound is also readable on screen.

### §6.11 The look

| | |
|---|---|
| **What** | One design, applied to every screen: the physical unit. |
| **Where** | `app/globals.css`, `components/ui/*`, every screen |
| **Behaviour** | §13 exactly: dark unit body, a green LCD panel for the money, chunky labelled buttons. Balances always use the LCD treatment; every screen has a way back to the table; the whole app is usable one-handed on a phone and on a tablet on a table. |
| **Depends on** | §6.1 |

**Done when** every screen uses the §13 tokens with no ad-hoc colours, the app is legible and
operable at 360 px wide and at tablet size, and a keyboard user can reach every action.

---

## §7 Data model

Postgres, in `public`. Every table is keyed to a game, and every game is owned by one Clerk user.
Money is `bigint` **minor units** (cents or pence) everywhere. There is no `float`, `real`,
`numeric` without a scale, or `money` column anywhere in this schema.

### `games`

| Column | Type | Notes |
|---|---|---|
| `id` | `uuid` pk, default `gen_random_uuid()` | |
| `host_id` | `text` not null | The Clerk user id (`sub`) of the banker. Indexed. |
| `name` | `text` not null | 1–60 characters. |
| `board_set` | `board_set` not null | `us` \| `uk`. Fixed once created. |
| `currency_symbol` | `text` not null | `$` or `£`, set from `board_set` on insert. |
| `starting_balance` | `bigint` not null default `150000` | 1500.00. |
| `status` | `game_status` not null default `setup` | `setup` \| `active` \| `ended`. |
| `winner_player_id` | `uuid` null, fk → `players.id` | Only when `ended`. |
| `created_at`, `updated_at` | `timestamptz` not null default `now()` | `updated_at` maintained by trigger. |
| `ended_at` | `timestamptz` null | |

### `players`

| Column | Type | Notes |
|---|---|---|
| `id` | `uuid` pk | |
| `game_id` | `uuid` not null, fk → `games.id` on delete cascade | |
| `name` | `text` not null | 1–24 characters. `unique (game_id, name)`. |
| `token` | `text` not null | One of the eight classic tokens. `unique (game_id, token)`. |
| `colour` | `text` not null | A hex colour from the §13 palette. |
| `sort_order` | `smallint` not null | Seat order around the table, 0–7. |
| `starting_balance` | `bigint` not null | Copied from the game on insert; editable until the game starts. |
| `status` | `player_status` not null default `active` | `active` \| `bankrupt`. |
| `bankrupt_to_player_id` | `uuid` null, fk → `players.id` | The creditor, or null for the bank. |
| `created_at` | `timestamptz` not null default `now()` | |

A game has at most 8 players — a `check` on a trigger, since a plain check cannot count rows.

### `board_spaces` — static, seeded, identical in every game

| Column | Type | Notes |
|---|---|---|
| `id` | `text` pk | `us:39`, `uk:01`. |
| `board_set` | `board_set` not null | |
| `space_index` | `smallint` not null | 0 (GO) to 39. `unique (board_set, space_index)`. |
| `name` | `text` not null | "Boardwalk", "Mayfair". |
| `kind` | `space_kind` not null | `go` \| `street` \| `railroad` \| `utility` \| `tax` \| `card` \| `jail` \| `free_parking` \| `go_to_jail`. |
| `group_name` | `text` null | "Dark Blue", "Brown", "Station". Null unless ownable. |
| `price` | `bigint` null | Minor units. Null for non-ownable spaces. |
| `house_cost` | `bigint` null | Streets only. |
| `mortgage_value` | `bigint` null | Half the price, as printed. |
| `rent_base` | `bigint` null | Streets: rent with no houses. |
| `rent_1` … `rent_4` | `bigint` null | Streets: rent with 1–4 houses. |
| `rent_hotel` | `bigint` null | Streets. |

Both sets use the same numbers at the same `space_index`; only `name` and the set differ.
Railroads and utilities leave the rent columns null: their rent is a rule, not a table (§6.8).

### `holdings` — one row per ownable space, per game

| Column | Type | Notes |
|---|---|---|
| `id` | `uuid` pk | |
| `game_id` | `uuid` not null, fk → `games.id` on delete cascade | |
| `space_id` | `text` not null, fk → `board_spaces.id` | `unique (game_id, space_id)`. |
| `owner_player_id` | `uuid` null, fk → `players.id` | Null means unowned (or the bank, after a bankruptcy). |
| `houses` | `smallint` not null default 0 | 0–4 houses, 5 means hotel. `check (houses between 0 and 5)`. |
| `mortgaged` | `boolean` not null default false | |
| `version` | `integer` not null default 1 | Bumped on every change, for optimistic concurrency (§9). |

Created for every ownable space when the game starts (§2 step 5).

### `transactions` — append-only, the source of truth

| Column | Type | Notes |
|---|---|---|
| `id` | `uuid` pk | |
| `game_id` | `uuid` not null, fk → `games.id` on delete cascade | |
| `kind` | `txn_kind` not null | `pay_in` \| `pay_bank` \| `pay_player` \| `collect` \| `rent` \| `buy_property` \| `build_house` \| `sell_house` \| `build_hotel` \| `sell_hotel` \| `mortgage` \| `redeem` \| `bankruptcy` \| `reversal`. |
| `from_player_id` | `uuid` null, fk → `players.id` | Null means the bank paid. |
| `to_player_id` | `uuid` null, fk → `players.id` | Null means the bank received. |
| `amount` | `bigint` not null | Positive minor units. `check (amount > 0 and amount <= 100000000)`. Direction is in the two player columns. |
| `holding_id` | `uuid` null, fk → `holdings.id` | Set for property movements. |
| `batch_id` | `uuid` null | Set when several rows are one action (a collect, a bankruptcy). Indexed. |
| `memo` | `text` null | ≤120 characters. Free text from the banker. |
| `reverses_transaction_id` | `uuid` null, fk → `transactions.id` | `unique`, so a row is reversed at most once. |
| `idempotency_key` | `text` not null | `unique (game_id, idempotency_key)`. |
| `created_by` | `text` not null | Clerk user id. |
| `created_at` | `timestamptz` not null default `now()` | Indexed with `game_id`. |

There is no `update` and no `delete` grant or policy on this table, for anybody (§9).

### `player_balances` — a view, not a table

`security_invoker = true`. One row per player: `player_id`, `game_id`, `balance` =
`starting_balance + sum(credits) − sum(debits)` over `transactions`, and `is_negative`.
A balance is **never** stored on `players`. This is the rule that makes the ledger and the cards
unable to disagree (§6.5).

### Who may read and write what

| Table | Read | Write |
|---|---|---|
| `games` | The signed-in user where `host_id = auth.jwt()->>'sub'` | Same. Insert sets `host_id` from the session; the client cannot choose it. |
| `players` | Rows whose game is the signed-in user's | Same, only while the game is `setup` or `active`. |
| `holdings` | Rows whose game is the signed-in user's | Same, only while the game is `active`. |
| `transactions` | Rows whose game is the signed-in user's | **Insert only**, and only while the game is `active`. No update, no delete. |
| `board_spaces` | Everyone signed in | Nobody. Only migrations. |
| `player_balances` | Rows whose game is the signed-in user's | Nobody; it is a view. |

Guests never touch the database. They have no session and no key; they tap a screen that is
already the banker's (§9).

---

## §8 API routes

All routes are Next.js Route Handlers under `app/api`. All of them require a Clerk session, and
all of them check that the game's `host_id` is the caller before doing anything. Errors are JSON:
`{ error: { code, message } }`, with `400` validation, `401` no session, `404` missing — a game that
is not the caller's answers the same as one that does not exist, so a `404` never says whether a
game is there — `409` conflict (already owned, game ended, duplicate name), `422` rule refused
(illegal build, bankrupt player), `429` too many writes, `500` the server could not answer —
the database refused or did not reply, which is not the caller's fault and is not dressed up as
one.

| Route | Method | Input | Output | Who may call |
|---|---|---|---|---|
| `/api/games` | `GET` | — | The host's games, newest first | Signed-in banker |
| `/api/games` | `POST` | `{ name, boardSet }` | The new game, `status: "setup"` | Signed-in banker |
| `/api/games/[id]` | `GET` | — | Everything the table needs: game, players with balances, holdings joined to spaces, the last 50 transactions | The game's host |
| `/api/games/[id]` | `PATCH` | `{ name?, status?, winnerPlayerId? }` | The updated game. `status: "active"` seeds the holdings; `"ended"` freezes the game | The game's host |
| `/api/games/[id]` | `DELETE` | — | `204`. Refused once the game has any transaction | The game's host |
| `/api/games/[id]/players` | `POST` | `{ name, token, colour }` | The new player, `balance` 0 rows written | The game's host, while `setup` |
| `/api/players/[id]` | `PATCH` | `{ name?, token?, colour?, sortOrder?, startingBalance? }` | The updated player | The game's host; `startingBalance` only while `setup` |
| `/api/players/[id]` | `DELETE` | — | `204`. Refused if the player has any transaction | The game's host, while `setup` |
| `/api/games/[id]/transactions` | `POST` | `{ kind, fromPlayerId?, toPlayerId?, amount, memo?, idempotencyKey }` | The written transaction(s) and the new balances | The game's host, while `active` |
| `/api/games/[id]/collect` | `POST` | `{ collectorPlayerId, payers: [{ playerId, amount }], memo?, idempotencyKey }` | One batch: one row per payer, each carrying the collector as its other end | The game's host, while `active` |
| `/api/games/[id]/rent` | `POST` | `{ holdingId, payerPlayerId, diceTotal?, idempotencyKey }` | The rent, how it was worked out, and the written transaction | The game's host, while `active` |
| `/api/games/[id]/holdings/[holdingId]` | `POST` | `{ action: "buy", playerId }` | The holding, owned, and the debit | The game's host, while `active` |
| `/api/holdings/[id]` | `POST` | `{ action: "build_house" \| "build_hotel" \| "sell_house" \| "sell_hotel" \| "mortgage" \| "redeem", version }` | The holding after the change, and the transaction | The game's host, while `active` |
| `/api/games/[id]/bankruptcy` | `POST` | `{ playerId, creditorPlayerId \| null, idempotencyKey }` | One batch: the cash transfer and every holding moved | The game's host, while `active` |
| `/api/transactions/[id]/reverse` | `POST` | `{ idempotencyKey }` | The reversal entry, and the new balances | The game's host, while `active` |
| `/api/boards/[set]` | `GET` | — | The 40 spaces of one set | Any signed-in user |

---

## §9 Security rules

Every pull request is checked against this table. A rule here is not a preference.

| # | Risk | The rule that stops it |
|---|---|---|
| 1 | One banker reads another banker's game | Row Level Security is enabled on every table and every policy compares the row's game to `auth.jwt()->>'sub'`. The route check is a second gate, never the only one. A table added without RLS fails review. |
| 2 | A guest's phone writes to the database | Guests have no account, no session and no key. They tap a screen that runs under the banker's session. There is no guest token, no anonymous sign-in and no public write path. |
| 3 | The service-role key leaks to the browser | `SUPABASE_SERVICE_ROLE_KEY` is server-only, never prefixed `NEXT_PUBLIC_`, never imported into a client component, never returned in a response. Only server code reads it, and only for the Clerk webhook and migrations. |
| 4 | A tampered client sends its own price | The server never trusts a price, a rent or a house cost from the request. It reads them from `board_spaces` and computes rent in `lib/rent.ts` on the server. A request carries ids, an amount the banker typed, and nothing else. |
| 5 | A player's balance is edited directly | `players` has no balance column at all. Balances are the `player_balances` view over an append-only ledger. There is no number to overwrite. |
| 6 | History is rewritten to hide a mistake | `transactions` has no `update` and no `delete` policy or grant for any role. A correction is a new `reversal` row (§6.6), and `reverses_transaction_id` is unique so a row reverses once. |
| 7 | A double tap charges twice | Every write carries an `idempotencyKey`, unique per game. A repeat returns the first result instead of writing again. Buttons also disable while in flight. |
| 8 | Money drifts by fractions | Every amount is a `bigint` in minor units, end to end: database, API, and the `lib/money.ts` helpers. No `float`, no `numeric` without scale, no `parseFloat` on money. Formatting happens once, at the edge. |
| 9 | A slipped key becomes a huge debt | The server rejects an amount that is not a positive integer, is above 1,000,000.00, or is not a whole minor unit. The keypad cannot produce one; the server refuses one anyway. A player's starting balance is a table setting rather than a keyed amount: it may be zero, and it may not be negative. |
| 10 | Two writes race and one is lost | Every holding carries a `version`; a write sends the version it saw and the server refuses a stale one with `409`. The game's `status` is re-read inside the same transaction as every write. |
| 11 | A bankruptcy half-happens | Bankruptcy, collect and every two-sided payment are single Postgres transactions via an RPC: all rows or none. There is no path that debits without crediting. |
| 12 | Rent is charged on a mortgaged space, or doubled wrongly | Rent is computed server-side from `holdings` and `board_spaces`, never sent by the client, and unit-tested for every space in both sets. |
| 13 | A player is charged after going out | Every write checks the game is `active` and the player is not `bankrupt`, inside the transaction, not before it. |
| 14 | Player names inject script | Names are rendered as text by React, never with `dangerouslySetInnerHTML`, never as raw HTML from the database. Length is capped at 24 characters on both sides. |
| 15 | A forged Clerk webhook creates users | The webhook route verifies the Svix signature with `CLERK_WEBHOOK_SECRET` and rejects anything unsigned. |
| 16 | SQL is injected through a name or a memo | All database access goes through `supabase-js` or parameterised RPC arguments. No string-built SQL anywhere. |
| 17 | A signed-out visitor probes the API | Every route handler calls Clerk's `auth()` first and returns `401` before touching the database. `middleware.ts` protects the pages; the routes protect themselves. |
| 18 | A preview writes to the live games | Preview and production share the staging Clerk application and Supabase project for this release. Preview URLs are SSO-locked to the team, and the only player data is a display name (§9 rule 23). Never point a preview or a local run at any other database. |
| 19 | Secrets are committed | `.env*` is gitignored except `.env.example`, which holds names and no values. CI fails a PR that adds a key-shaped string. |
| 20 | A view leaks rows around RLS | `player_balances` is created with `security_invoker = true`, so it runs under the caller's policies. |
| 21 | An ended game is edited | `status = 'ended'` blocks every write policy on `players`, `holdings` and `transactions`, and the UI hides the controls. |
| 22 | A write flood burns the free tier | Writes are limited per host per minute at the route, and the transaction cap in §5 closes the door long before the quota does. |
| 23 | A player's email or real name is stored | The app stores a display name only — the name typed at the table. No email, no phone, no address, for guests or for the banker. |
| 24 | Logs leak a whole game | Logs carry ids, codes and timings. Never a full request body, never a balance, never a name. |
| 25 | An owner loses their game to a Clerk account change | A game belongs to a Clerk user id, which is stable across email and name changes. Deleting the Clerk user leaves the games in place, unreachable by anyone else. |

---

## §10 Repo layout

```
.
├── CLAUDE.md                     # how the team works
├── docs/
│   ├── project.md                # this file
│   └── plan.md                   # the phases
├── app/
│   ├── layout.tsx                # Clerk provider, fonts, §13 shell
│   ├── globals.css               # §13 tokens
│   ├── (auth)/sign-in/           # the only signed-out route
│   ├── (app)/
│   │   ├── layout.tsx            # header, APP_NAME, sound toggle
│   │   └── games/
│   │       ├── page.tsx          # the game list
│   │       ├── new/page.tsx      # create
│   │       └── [id]/
│   │           ├── page.tsx      # the table
│   │           ├── setup/        # players and starting balances
│   │           ├── bank/         # the unit: card slot, keypad, buttons
│   │           ├── ledger/       # properties
│   │           └── history/      # the ledger of money
│   └── api/                      # §8, one folder per route
├── components/
│   ├── ui/                       # shadcn primitives, restyled
│   ├── player-card.tsx
│   ├── keypad.tsx
│   ├── card-slot.tsx
│   ├── ledger.tsx
│   ├── charge-rent.tsx
│   ├── bankrupt-dialog.tsx
│   └── sound-toggle.tsx
├── lib/
│   ├── app-config.ts             # APP_NAME and nothing else
│   ├── types.ts                  # the shared types — defined once, never redefined
│   ├── money.ts                  # minor units, formatting, parsing
│   ├── rent.ts                   # the rent rules
│   ├── board.ts                  # board helpers
│   ├── ledger.ts                 # balance and history helpers
│   ├── sound.ts                  # the unit's voice
│   └── supabase/                 # server and browser clients
├── supabase/
│   ├── migrations/               # schema, RLS, functions, board data
│   └── seed.sql                  # local only
├── tests/
│   ├── unit/                     # Vitest: money, rent, ledger
│   └── e2e/                      # Playwright: the §2 click-path
└── .github/workflows/            # checks, and the staging migration
```

`lib/types.ts` is the shared contract: the row shapes, the enums, the request and response bodies.
It is defined once and imported everywhere. A second definition of a type that already exists
there is a review failure.

---

## §11 Environment variables

Names only. Values live in Vercel, in `.env.local` (gitignored) and in HQ's app variables — never
in the repository.

| Name | Used by | Public or secret |
|---|---|---|
| `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` | Browser and server, Clerk sign-in | Public |
| `CLERK_SECRET_KEY` | Server only, Clerk sessions and webhooks | **Secret** |
| `CLERK_WEBHOOK_SECRET` | Server only, verifying the Clerk webhook | **Secret** |
| `NEXT_PUBLIC_SUPABASE_URL` | Browser and server | Public |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Browser and server, under RLS | Public |
| `SUPABASE_SERVICE_ROLE_KEY` | Server only, webhook and migrations. Never in a client bundle | **Secret** |
| `SUPABASE_PROJECT_ID` | CI, targeting the staging project | **Secret** |
| `SUPABASE_ACCESS_TOKEN` | CI, applying staging migrations | **Secret** |
| `DATABASE_URL` | Local migrations only | **Secret** |

Two Clerk and two Supabase sets exist — production and staging — and they are never mixed (§4).

---

## §12 Out of scope

| Not building | Why |
|---|---|
| The board, dice, movement and tokens on the table | The answer was "banking + property ledger". The board is physical; the app is the unit and the deeds. |
| Chance and Community Chest decks | The cards are physical and their effects are money the banker keys in (§2 step 7/8). A deck would mean implementing 32 card texts and a card-order RNG for no gain at the table. |
| Turn order, auctions, trading between players | Trading is talk at the table; the money and property movements it produces are ordinary transactions. Auctions need the board and the bidding rules. |
| Multiplayer across devices in real time | One shared device was the answer. Two phones writing the same game would add realtime sync, presence and conflict rules for a game played sitting down. |
| Accounts for players | Guests just tap. Requiring eight sign-ups before a first roll would cost more than it gives. |
| A custom board editor | Both standard sets ship seeded. An editor means a property CRUD UI and a rent-table validator for an edition nobody owns. |
| Money in any other currency, or multiple currencies in one game | The set decides the symbol. Two currencies in one game is a ledger with an exchange rate. |
| Native iOS or Android apps | The shared device is a browser on a table. |
| Offline mode | A game needs one device and one connection; a stale local copy of the ledger is a wrong balance. |
| Languages other than English | One table, one language. |
| Analytics, tracking, ads, accounts of any kind beyond the banker's | Nothing to sell (§5), and nothing to learn about a game night. |

---

## §13 Design

**One look: the physical unit.** Dark moulded plastic, a small green LCD that is the only thing
that glows, a card slot, and three chunky buttons. Everything in the app is one of those four
things, on every screen.

### Tokens

| Token | Value | Use |
|---|---|---|
| `--unit-body` | `#1C1C1E` | Page background, the "plastic" |
| `--unit-panel` | `#2A2A2E` | Cards, the table, dialogs |
| `--unit-edge` | `#3A3A3F` | Borders, the card slot's mouth |
| `--lcd-bg` | `#0B2E13` | The display panel behind every balance |
| `--lcd-digit` | `#7CFC9B` | Balances, the running total, the amount being keyed |
| `--lcd-dim` | `#5AB073` | Labels inside the display |
| `--lcd-alert` | `#FF6B5A` | Negative balances, refused actions, the shortfall |
| `--pay-in` | `#2E9E5B` | **PAY IN** |
| `--pay-bank` | `#C0392B` | **PAY BANK** |
| `--pay-player` | `#D68910` | **PAY ANOTHER PLAYER** |
| `--text` | `#F2F2F7` | Body text |
| `--text-dim` | `#9A9AA2` | Secondary text |

**The eight player colours** (§6.3), one per player, chosen at setup. Each is measured at 4.5:1
or better against `--unit-panel`, the card background, so they clear the threshold for text and
not merely the 3:1 one for non-text marks — a player's colour is a mark on a card, never the only
thing naming them.

| Token | Value |
|---|---|
| `--player-red` | `#EC6A52` |
| `--player-orange` | `#E69F00` |
| `--player-yellow` | `#E3D04A` |
| `--player-green` | `#4FB477` |
| `--player-teal` | `#45C4C4` |
| `--player-blue` | `#6E9FE8` |
| `--player-violet` | `#B98CE8` |
| `--player-pink` | `#D98BB8` |

Group colours for the ledger come from the board itself — brown, light blue, pink, orange, red,
yellow, green, dark blue — as a left edge on each space, always with the group's name written
beside it, never colour alone. They are named as the board data names them, and six are the
printed board's colours unchanged; brown and dark blue are lifted to keep their hue while clearing
the 3:1 a non-text mark needs.

| Token | Value | Group |
|---|---|---|
| `--group-brown` | `#C87148` | Brown |
| `--group-light-blue` | `#AAE0FA` | Light Blue |
| `--group-pink` | `#D93A96` | Pink |
| `--group-orange` | `#F7941D` | Orange |
| `--group-red` | `#ED1B24` | Red |
| `--group-yellow` | `#FEF200` | Yellow |
| `--group-green` | `#1FB25A` | Green |
| `--group-dark-blue` | `#008CE5` | Dark Blue |

### Type and shape

- Balances and amounts: a monospace face with tabular figures (IBM Plex Mono), always inside the
  LCD panel, always right-aligned, always two decimal places, thousands separated.
- Everything else: one sans face (Inter). Names, labels, headings.
- Corners 8 px on panels, 12 px on the unit itself, 4 px on keys. Nothing is round.
- Buttons are 56 px tall, full-width on a phone, with the label in the button and the amount on
  the display — the unit's own layout.
- The card slot is a horizontal strip of player cards; the inserted card lifts 4 px and gains a
  bright edge. That is the only animation in the app.

### Rules

- Every action is reachable by keyboard, with a visible focus ring in `--lcd-digit`.
- Text contrast is at least 4.5:1 against its background. `--lcd-digit` on `--lcd-bg` is 11:1.
- Meaning is never carried by colour alone: a negative balance shows the minus sign and the word
  "negative"; a mortgaged space says "Mortgaged"; a bankrupt card says "Out".
- Tap targets are at least 44 px, and the whole app works one-handed at 360 px wide.
- Sound is on by default with a visible mute; every sound has an on-screen equivalent (§6.10).
- `prefers-reduced-motion` removes the card lift; nothing else moves.
