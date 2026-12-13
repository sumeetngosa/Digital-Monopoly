-- The API roles' privileges, written out instead of inherited.
--
-- **Why this migration exists.** The Phase 1 migrations relied on Supabase's
-- *default privileges* to give `anon`, `authenticated` and `service_role` access
-- to tables created in `public`. Those defaults hold in the local stack — and in
-- a reconstruction of it — which is why the behavioural checks all passed while
-- the staging project answered `42501 permission denied` to the API roles on
-- every relation the app uses. They evidently did not apply to what
-- `supabase db push` created there.
--
-- The privileges below are therefore granted explicitly, so the schema carries
-- its own access rules rather than inheriting whatever defaults a particular
-- Supabase environment happens to have. Nothing here changes a table, a column,
-- a policy or a row: it is grants only, additive and forward-only like every
-- other migration.
--
-- **What each role gets, and why.**
--
-- `authenticated` — the signed-in banker, and the only role the app uses. §7's
-- "Who may read and write what" decides which privileges, and the policies in
-- the RLS migration then narrow them row by row: a grant is the door, a policy
-- is the lock. §7's "only while the game is `setup` or `active`" is a condition
-- for the policy, not a reason to withhold the grant.
--
-- `transactions` — **select and insert only.** §7 and §9 rule 6 say there is no
-- update and no delete grant for anybody: the ledger is append-only and a
-- correction is a `reversal` row. The revokes are re-asserted at the foot of this
-- file rather than assumed to still hold.
--
-- `board_spaces` — select. The 40 spaces of each set are seeded by a migration
-- and written by nobody (§7).
--
-- `player_balances` — select. It is a view, and it runs as the caller
-- (`security_invoker = true`), so the policies on the tables underneath still
-- decide which rows it returns (§9 rule 20).
--
-- `anon` — **nothing.** Guests have no session, no key and no token (§9 rule 2),
-- so a request without a session is refused outright rather than answered with an
-- empty result.
--
-- `service_role` — **select on all six relations, and nothing more.** §11 gives
-- the service key exactly two jobs, the webhook and migrations, and today neither
-- needs to read these tables: §7 has no user table for a webhook to write to,
-- §9 rule 25 keeps a deleted Clerk user's games in place rather than tidying
-- them away, and migrations run as the table owner (`postgres`), not as this
-- role. Select is granted because it is the role server-side diagnosis and
-- support use, and reading cannot rewrite history or move money: every write
-- still goes through a route handler under the banker's own session, or through
-- the RPCs (§9 rule 11). The revokes below hold this role to reads on
-- `transactions` as well.
--
-- Not granted anywhere: `execute` on the money RPCs beyond `authenticated`,
-- which already holds it from the migration that created them, and `insert`,
-- `update` or `delete` on `board_spaces` for any role.

grant usage on schema public to anon, authenticated, service_role;

-- The game, its players and its property: the host's, and narrowed by policy.
grant select, insert, update, delete
  on public.games, public.players, public.holdings
  to authenticated;

-- The ledger: read and append, never change (§7, §9 rule 6).
grant select, insert on public.transactions to authenticated;

-- The board: read for the signed-in user, written by nobody but a migration.
grant select on public.board_spaces to authenticated;

-- The view: read. A balance is never written anywhere (§9 rule 5).
grant select on public.player_balances to authenticated;

-- The service role reads, and nothing else.
grant select
  on public.games, public.players, public.holdings, public.transactions,
     public.board_spaces, public.player_balances
  to service_role;

-- Re-asserted, so that a grant somewhere else can never quietly undo the two
-- rules the contract states as absolutes: history is append-only (§9 rule 6) and
-- the board is written by nobody (§7).
revoke update, delete on public.transactions
  from anon, authenticated, service_role;

revoke insert, update, delete on public.board_spaces
  from anon, authenticated, service_role;

-- Nothing anonymous reads or writes anything in this schema.
revoke all
  on public.games, public.players, public.holdings, public.transactions,
     public.board_spaces, public.player_balances
  from anon;
