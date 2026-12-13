-- Row Level Security: who may read and write what (§7, §9 rules 1, 2, 5, 6, 21).
--
-- Every table has RLS enabled and every policy compares the row's game to the
-- signed-in banker's Clerk `sub` (§9 rule 1). The route handlers check the
-- session as well; this is the gate that does not depend on them being right.
--
-- Policies are `to authenticated` on purpose: a guest has no session, no key and
-- no token, so `anon` has no policy to match and no path to a row (§9 rule 2).
--
-- `(select auth.jwt() ->> 'sub')` rather than a bare call, so the JWT is read
-- once per statement instead of once per row (Supabase's own performance advice
-- for policies).

alter table public.games enable row level security;
alter table public.players enable row level security;
alter table public.board_spaces enable row level security;
alter table public.holdings enable row level security;
alter table public.transactions enable row level security;

-- --------------------------------------------------------------------------
-- games — the banker's own games, and nobody else's.
-- --------------------------------------------------------------------------

create policy games_select_own on public.games
  for select to authenticated
  using (host_id = (select auth.jwt() ->> 'sub'));

-- The client cannot choose the banker: the insert only passes if `host_id` is
-- already the caller's `sub`, and the route sets it from the session (§7).
create policy games_insert_own on public.games
  for insert to authenticated
  with check (host_id = (select auth.jwt() ->> 'sub'));

-- `host_id` cannot be handed to somebody else by an update: same expression on
-- both sides.
create policy games_update_own on public.games
  for update to authenticated
  using (host_id = (select auth.jwt() ->> 'sub'))
  with check (host_id = (select auth.jwt() ->> 'sub'));

-- Deleting a game takes its players, holdings and transactions with it (the
-- foreign keys cascade). The route refuses once the game has a transaction; the
-- cascade is what makes the refusal a rule rather than a tidy-up.
create policy games_delete_own on public.games
  for delete to authenticated
  using (host_id = (select auth.jwt() ->> 'sub'));

-- --------------------------------------------------------------------------
-- players — rows whose game is the caller's, written only while the game is
-- `setup` or `active` (§7). An ended game is read-only (§9 rule 21).
-- --------------------------------------------------------------------------

create policy players_select_own on public.players
  for select to authenticated
  using (
    exists (
      select 1 from public.games g
      where g.id = players.game_id
        and g.host_id = (select auth.jwt() ->> 'sub')
    )
  );

create policy players_insert_own on public.players
  for insert to authenticated
  with check (
    exists (
      select 1 from public.games g
      where g.id = players.game_id
        and g.host_id = (select auth.jwt() ->> 'sub')
        and g.status in ('setup', 'active')
    )
  );

create policy players_update_own on public.players
  for update to authenticated
  using (
    exists (
      select 1 from public.games g
      where g.id = players.game_id
        and g.host_id = (select auth.jwt() ->> 'sub')
        and g.status in ('setup', 'active')
    )
  )
  with check (
    exists (
      select 1 from public.games g
      where g.id = players.game_id
        and g.host_id = (select auth.jwt() ->> 'sub')
        and g.status in ('setup', 'active')
    )
  );

create policy players_delete_own on public.players
  for delete to authenticated
  using (
    exists (
      select 1 from public.games g
      where g.id = players.game_id
        and g.host_id = (select auth.jwt() ->> 'sub')
        and g.status in ('setup', 'active')
    )
  );

-- --------------------------------------------------------------------------
-- holdings — read by the game's host, written only while the game is `active`
-- (§7; the rows are created when the game starts and frozen when it ends).
-- --------------------------------------------------------------------------

create policy holdings_select_own on public.holdings
  for select to authenticated
  using (
    exists (
      select 1 from public.games g
      where g.id = holdings.game_id
        and g.host_id = (select auth.jwt() ->> 'sub')
    )
  );

create policy holdings_insert_own on public.holdings
  for insert to authenticated
  with check (
    exists (
      select 1 from public.games g
      where g.id = holdings.game_id
        and g.host_id = (select auth.jwt() ->> 'sub')
        and g.status = 'active'
    )
  );

create policy holdings_update_own on public.holdings
  for update to authenticated
  using (
    exists (
      select 1 from public.games g
      where g.id = holdings.game_id
        and g.host_id = (select auth.jwt() ->> 'sub')
        and g.status = 'active'
    )
  )
  with check (
    exists (
      select 1 from public.games g
      where g.id = holdings.game_id
        and g.host_id = (select auth.jwt() ->> 'sub')
        and g.status = 'active'
    )
  );

create policy holdings_delete_own on public.holdings
  for delete to authenticated
  using (
    exists (
      select 1 from public.games g
      where g.id = holdings.game_id
        and g.host_id = (select auth.jwt() ->> 'sub')
        and g.status = 'active'
    )
  );

-- --------------------------------------------------------------------------
-- transactions — read by the game's host, **insert only** while the game is
-- `active`. There is no update policy and no delete policy, for anybody, and the
-- grants for both are revoked below: history is append-only, and a correction is
-- a `reversal` row (§6.6, §9 rule 6).
-- --------------------------------------------------------------------------

create policy transactions_select_own on public.transactions
  for select to authenticated
  using (
    exists (
      select 1 from public.games g
      where g.id = transactions.game_id
        and g.host_id = (select auth.jwt() ->> 'sub')
    )
  );

create policy transactions_insert_own on public.transactions
  for insert to authenticated
  with check (
    exists (
      select 1 from public.games g
      where g.id = transactions.game_id
        and g.host_id = (select auth.jwt() ->> 'sub')
        and g.status = 'active'
    )
    -- The ledger records who wrote it, and it cannot be somebody else (§7).
    and created_by = (select auth.jwt() ->> 'sub')
  );

-- --------------------------------------------------------------------------
-- board_spaces — the board is public to every signed-in user and is written by
-- nobody: it is seeded by a migration (CLAUDE.md, §7).
-- --------------------------------------------------------------------------

create policy board_spaces_select_all on public.board_spaces
  for select to authenticated
  using (true);

-- --------------------------------------------------------------------------
-- Grants.
--
-- Supabase grants `anon`, `authenticated` and `service_role` every privilege on
-- a new table in `public`. RLS already decides who may do what, but "no update
-- and no delete grant on this table, for anybody" (§7, §9 rule 6) is a grant
-- rule, so it is written as one: revoking the privilege means the operation is
-- refused even for a caller who somehow satisfies a policy, and even for the
-- service role.
-- --------------------------------------------------------------------------

revoke update, delete on public.transactions from anon, authenticated, service_role;

-- The board is seeded by migrations only (§7).
revoke insert, update, delete on public.board_spaces
  from anon, authenticated, service_role;

-- Nothing anonymous reads the schema.
revoke all on public.games, public.players, public.holdings, public.transactions,
  public.board_spaces from anon;
