-- Buying a property (§2 step 11, §6.7, §9 rules 4, 10, 12).
--
-- One function, one transaction: the game's row lock, the holding's row lock, the
-- printed price read from `board_spaces`, one `buy_property` row, the holding's
-- new owner and its bumped version — all of it or none of it.
--
-- **The price is the board's.** The function takes ids and nothing else: no amount
-- arrives from the route or the screen, and there is no price argument to
-- tamper with (§9 rule 4). It reads `board_spaces.price` for the holding's space
-- and writes exactly that.
--
-- **The buyer is at this table and not out** (§9 rule 13), checked inside the
-- transaction after the game is locked. The game is re-read `for update`, so its
-- `active` status is the one at write time rather than one read before the lock.
--
-- **A second buy is a conflict, not a second debit.** The holding is locked
-- `for update`; a row that already has an owner raises 23505, which the route
-- maps to §8's 409 conflict. The game's lock serialises two buys of the same
-- space, and the holding's lock serialises the retry after the first commit.
--
-- **Idempotency.** The transaction's key is derived from the holding and the
-- version read under the lock: `buy:<holding_id>:<version>`. A holding can
-- become unowned again after a bankruptcy to the bank (§6.9), so a key fixed to
-- the holding alone would refuse the second, legitimate purchase; the version
-- trigger bumps `version` on every ownership change, so each unowned-to-owned
-- transition gets its own key. A replay of the same request finds the owner set
-- and is refused before an insert is attempted.
--
-- **`created_by` is the session's `sub`, not an argument.** A write cannot name
-- somebody else as its author (§7, §9 rules 1 and 16).
--
-- **SQLSTATEs**, the mapping the routes share (written out in the pay_player
-- migration):
--
--   22023 invalid_parameter_value   -> 400 validation
--   42501 insufficient_privilege    -> 404 not the caller's game (also: no session)
--   P0002 no_data_found             -> 404 missing
--   55000 object_not_in_prerequisite_state -> 409 conflict (the game is not active)
--   23505 unique_violation          -> 409 conflict (already owned)
--   P0001 raise_exception           -> 422 rule refused
--
-- Additive and forward-only: a new function, no table and no column touched.
create function public.buy_holding(
  p_game_id uuid,
  p_holding_id uuid,
  p_player_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_host text := auth.jwt() ->> 'sub';
  v_game public.games;
  v_holding public.holdings;
  v_price bigint;
  v_row public.transactions;
  v_idempotency_key text;
begin
  if v_host is null then
    raise exception 'no session' using errcode = '42501';
  end if;

  if p_game_id is null or p_holding_id is null or p_player_id is null then
    raise exception 'a buy needs a game, a holding and a buyer'
      using errcode = '22023';
  end if;

  -- The game's row lock: its status is re-read inside the transaction, and two
  -- writes to this game cannot interleave (§9 rules 10 and 13).
  select * into v_game from public.games g where g.id = p_game_id for update;

  if not found then
    raise exception 'no such game' using errcode = 'P0002';
  end if;

  if v_game.host_id <> v_host then
    raise exception 'that game belongs to another banker'
      using errcode = '42501';
  end if;

  if v_game.status <> 'active' then
    raise exception 'the game is not active' using errcode = '55000';
  end if;

  -- The holding's row lock: the owner and version cannot change underneath this
  -- write, and a second buy of the same space sees the first one's result.
  select * into v_holding
  from public.holdings h
  where h.id = p_holding_id
    and h.game_id = p_game_id
  for update;

  if not found then
    raise exception 'no such holding' using errcode = 'P0002';
  end if;

  -- A second buy is a conflict, never a second debit (§6.7, §8).
  if v_holding.owner_player_id is not null then
    raise exception 'That space is already owned.' using errcode = '23505';
  end if;

  -- The buyer is at this table and not bankrupt (§9 rule 13).
  if not exists (
    select 1 from public.players p
    where p.id = p_player_id
      and p.game_id = p_game_id
      and p.status = 'active'
  ) then
    raise exception 'That player cannot buy — they are not at this table, or are out.'
      using errcode = 'P0001';
  end if;

  -- The printed price, from the board and only from the board (§9 rule 4).
  select bs.price into v_price
  from public.board_spaces bs
  where bs.id = v_holding.space_id;

  if v_price is null or v_price <= 0 then
    raise exception 'That space is not for sale.' using errcode = 'P0001';
  end if;

  v_idempotency_key := 'buy:' || p_holding_id::text || ':' || v_holding.version::text;

  -- The ledger row: the buyer paid the bank the printed price (§7's direction
  -- is in the two ends, and the bank is the absent one).
  insert into public.transactions (
    game_id, kind, from_player_id, to_player_id, amount, holding_id,
    idempotency_key, created_by
  )
  values (
    p_game_id, 'buy_property', p_player_id, null, v_price, p_holding_id,
    v_idempotency_key, v_host
  )
  returning * into v_row;

  -- The space is theirs. The version trigger bumps `version` (§7, §9 rule 10);
  -- `returning *` is the row after the trigger, so the answer carries the new
  -- version the next write must send back.
  update public.holdings h
  set owner_player_id = p_player_id
  where h.id = p_holding_id
  returning * into v_holding;

  -- The game was played, so its `updated_at` moves: the list's "last played".
  update public.games g set updated_at = now() where g.id = p_game_id;

  return jsonb_build_object(
    'holding', to_jsonb(v_holding),
    'transaction', to_jsonb(v_row)
  );
end;
$$;

revoke execute on function public.buy_holding(uuid, uuid, uuid)
  from anon, public;
grant execute on function public.buy_holding(uuid, uuid, uuid)
  to authenticated;
