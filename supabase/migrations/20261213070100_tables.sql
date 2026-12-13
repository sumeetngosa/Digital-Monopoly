-- The five tables of §7, with every column, default, foreign key, unique
-- constraint and check exactly as §7 gives them.
--
-- Money is `bigint` minor units everywhere (§7, §9 rule 8). There is no `float`,
-- no `real`, no `numeric` and no `money` column in this schema.
--
-- A player's balance is *not* here. It is the `player_balances` view over
-- `transactions` (the next migration), which is the rule that stops the ledger
-- and the cards from disagreeing (§6.5, §9 rule 5).

create table public.games (
  id uuid primary key default gen_random_uuid(),
  -- The Clerk user id (`sub`) of the banker. Indexed: every list screen and every
  -- policy starts here.
  host_id text not null,
  name text not null,
  board_set public.board_set not null,
  -- '$' or '£', set from `board_set` by the trigger in the next migration, so the
  -- client cannot send a symbol that disagrees with the board.
  currency_symbol text not null,
  starting_balance bigint not null default 150000,
  status public.game_status not null default 'setup',
  -- The winner, only once the game has ended. The foreign key to `players` is
  -- added below, after `players` exists.
  winner_player_id uuid null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  ended_at timestamptz null,

  constraint games_name_length check (char_length(name) between 1 and 60),
  constraint games_currency_symbol check (currency_symbol in ('$', '£')),
  constraint games_currency_matches_board_set check (
    (board_set = 'us' and currency_symbol = '$')
    or (board_set = 'uk' and currency_symbol = '£')
  ),
  -- §7: "Only when `ended`".
  constraint games_winner_only_when_ended check (
    winner_player_id is null or status = 'ended'
  )
);

create index games_host_id_idx on public.games (host_id);

create table public.players (
  id uuid primary key default gen_random_uuid(),
  game_id uuid not null references public.games (id) on delete cascade,
  name text not null,
  -- One of the eight classic tokens, unique within the game. §7 names the eight
  -- but the contract does not list them, so the column is text with the
  -- uniqueness rule and no invented value list (flagged in the PR).
  token text not null,
  -- A hex colour. §7 says "from the §13 palette"; §13's palette is the CSS token
  -- set, so the format is enforced and the list is not (flagged in the PR).
  colour text not null,
  -- Seat order around the table.
  sort_order smallint not null,
  -- Copied from the game on insert (trigger in the next migration); editable
  -- until the game starts.
  starting_balance bigint not null,
  status public.player_status not null default 'active',
  -- The creditor, or null for the bank.
  bankrupt_to_player_id uuid null references public.players (id),
  created_at timestamptz not null default now(),

  constraint players_name_length check (char_length(name) between 1 and 24),
  constraint players_colour_is_hex check (colour ~ '^#[0-9A-Fa-f]{6}$'),
  constraint players_sort_order check (sort_order between 0 and 7),
  unique (game_id, name),
  unique (game_id, token)
);

-- `games.winner_player_id` points at a player, and a player points at a game, so
-- one of the two foreign keys has to be added after both tables exist.
alter table public.games
  add constraint games_winner_player_id_fkey
  foreign key (winner_player_id) references public.players (id);

-- Static, seeded, identical in every game: the 40 spaces of each set, written by
-- the board-data migration. Readable by everyone signed in, writable by nobody
-- (§7), and seeded by a migration rather than at runtime (CLAUDE.md).
create table public.board_spaces (
  -- 'us:39', 'uk:01'.
  id text primary key,
  board_set public.board_set not null,
  -- 0 (GO) to 39.
  space_index smallint not null,
  name text not null,
  kind public.space_kind not null,
  group_name text null,
  price bigint null,
  house_cost bigint null,
  mortgage_value bigint null,
  rent_base bigint null,
  rent_1 bigint null,
  rent_2 bigint null,
  rent_3 bigint null,
  rent_4 bigint null,
  rent_hotel bigint null,

  constraint board_spaces_index check (space_index between 0 and 39),
  unique (board_set, space_index)
);

-- One row per ownable space, per game, created when the game starts (§2 step 5).
-- A balance is never stored; a *holding* is stored, and `version` is how two
-- writes that race are caught (§9 rule 10).
create table public.holdings (
  id uuid primary key default gen_random_uuid(),
  game_id uuid not null references public.games (id) on delete cascade,
  space_id text not null references public.board_spaces (id),
  -- Null means unowned, or the bank, after a bankruptcy.
  owner_player_id uuid null references public.players (id),
  -- 0–4 houses, 5 means a hotel.
  houses smallint not null default 0,
  mortgaged boolean not null default false,
  version integer not null default 1,
  check (houses between 0 and 5),
  unique (game_id, space_id)
);

-- Append-only, and the source of truth for money. There is no `update` and no
-- `delete` grant or policy on this table, for anybody (§7, §9 rule 6); the
-- grants are revoked in the RLS migration. A correction is a new `reversal` row
-- that links to the original (§6.6).
create table public.transactions (
  id uuid primary key default gen_random_uuid(),
  game_id uuid not null references public.games (id) on delete cascade,
  kind public.txn_kind not null,
  -- Null means the bank paid.
  from_player_id uuid null references public.players (id),
  -- Null means the bank received.
  to_player_id uuid null references public.players (id),
  -- Positive minor units; the direction is in the two player columns.
  amount bigint not null,
  -- Set for property movements.
  holding_id uuid null references public.holdings (id),
  -- Set when several rows are one action (a collect, a bankruptcy).
  batch_id uuid null,
  memo text null,
  -- Unique, so a row is reversed at most once.
  reverses_transaction_id uuid null references public.transactions (id),
  idempotency_key text not null,
  created_by text not null,
  created_at timestamptz not null default now(),

  constraint transactions_amount check (amount > 0 and amount <= 100000000),
  constraint transactions_memo_length check (memo is null or char_length(memo) <= 120),
  -- A row moves money between two ends; at least one of them is a player. Both
  -- null would be a movement with no source and no destination.
  constraint transactions_has_an_end check (
    from_player_id is not null or to_player_id is not null
  ),
  unique (game_id, idempotency_key),
  unique (reverses_transaction_id)
);

create index transactions_batch_id_idx on public.transactions (batch_id);
create index transactions_game_id_created_at_idx
  on public.transactions (game_id, created_at desc);
