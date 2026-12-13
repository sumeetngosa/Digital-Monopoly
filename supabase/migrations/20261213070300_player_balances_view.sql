-- `player_balances`: one row per player, computed from the ledger (§7).
--
-- A balance is never stored on `players` — there is no column to overwrite, so a
-- card and the ledger cannot disagree (§6.5, §9 rule 5). Every amount here is
-- `bigint` minor units: `sum(bigint)` is `numeric` in Postgres, so the sum is
-- cast back, and no `numeric` leaks out of this view (§7, §9 rule 8).
--
-- `security_invoker = true` (§9 rule 20): the view runs as the caller, so the
-- policies on `players` and `transactions` decide which rows it can see. Without
-- it the view would run as its owner and hand one banker another's balances.

create view public.player_balances
with (security_invoker = true)
as
with legs as (
  -- Every transaction is up to two legs: a credit to the player who received,
  -- a debit from the player who paid. A null side means the bank, which has no
  -- balance to move, so it contributes no leg.
  select t.game_id, t.to_player_id as player_id, t.amount as delta
  from public.transactions t
  where t.to_player_id is not null

  union all

  select t.game_id, t.from_player_id as player_id, -t.amount as delta
  from public.transactions t
  where t.from_player_id is not null
),
ledger as (
  select l.game_id, l.player_id, sum(l.delta)::bigint as delta
  from legs l
  group by l.game_id, l.player_id
)
select
  p.id as player_id,
  p.game_id,
  p.starting_balance + coalesce(l.delta, 0) as balance,
  (p.starting_balance + coalesce(l.delta, 0)) < 0 as is_negative
from public.players p
left join ledger l
  on l.player_id = p.id
 and l.game_id = p.game_id;

-- Read-only for the app: it is a view, and nobody writes to it (§7).
revoke all on public.player_balances from anon;
grant select on public.player_balances to authenticated;
