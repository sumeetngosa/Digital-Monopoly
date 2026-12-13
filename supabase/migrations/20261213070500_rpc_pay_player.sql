-- The two-sided payment (§2 step 9, §9 rule 11).
--
-- One player pays another: one row, with both ends on it (`from_player_id` and
-- `to_player_id`, §7), so the debit and the credit are written together or not at
-- all. There is no path that debits without crediting.
--
-- **SQLSTATEs and the HTTP codes the routes map them to** (§8). Written down here
-- because the mapping is a rule the routes have to keep:
--
--   22023 invalid_parameter_value   -> 400 validation
--   42501 insufficient_privilege    -> 403 not your game (also: no session)
--   P0002 no_data_found             -> 404 missing
--   55000 object_not_in_prerequisite_state -> 409 conflict (the game is not active)
--   23505 unique_violation          -> 409 conflict
--   P0001 raise_exception           -> 422 rule refused
--
-- `security definer` with an empty `search_path`: the function writes to tables
-- whose policies are written for a route handler's session, and it does its own
-- authorisation first — the session's `sub` must be the game's `host_id`, checked
-- inside the transaction, not before it (§9 rule 13). Every name is
-- schema-qualified because the empty search path is the point.
create function public.pay_player(
  p_game_id uuid,
  p_from_player_id uuid,
  p_to_player_id uuid,
  p_amount bigint,
  p_memo text,
  p_idempotency_key text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_host text := auth.jwt() ->> 'sub';
  v_game public.games;
  v_row public.transactions;
  v_existing public.transactions;
begin
  -- Who is asking. The route checks the session too; this is the gate that does
  -- not depend on the route being right (§9 rules 1, 17).
  if v_host is null then
    raise exception 'no session' using errcode = '42501';
  end if;

  -- Arguments first, before anything is locked or written.
  if p_from_player_id is null or p_to_player_id is null then
    raise exception 'a payment needs a payer and a payee'
      using errcode = '22023';
  end if;

  if p_from_player_id = p_to_player_id then
    raise exception 'a player cannot pay themselves'
      using errcode = '22023';
  end if;

  -- §9 rule 9: a positive whole number of minor units, at most 1,000,000.00.
  -- The keypad cannot produce anything else; the server refuses it anyway.
  if p_amount is null or p_amount <= 0 or p_amount > 100000000 then
    raise exception 'the amount must be between 0.01 and 1000000.00'
      using errcode = '22023';
  end if;

  if p_idempotency_key is null or length(p_idempotency_key) = 0 then
    raise exception 'a payment needs an idempotency key'
      using errcode = '22023';
  end if;

  -- Lock the game for the rest of the transaction: it serialises two writes to
  -- the same table and lets the status be re-read inside the transaction rather
  -- than trusted from before it (§9 rules 10, 13).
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

  -- Idempotency (§9 rule 7): the key is unique per game, so a double tap finds
  -- the first write and gets it back instead of moving money twice.
  select * into v_existing
  from public.transactions t
  where t.game_id = p_game_id
    and t.idempotency_key = p_idempotency_key;

  if found then
    return jsonb_build_object(
      'transactions', jsonb_build_array(to_jsonb(v_existing)),
      'balances', public.game_balances(p_game_id)
    );
  end if;

  -- Both players are at this table and neither is out (§9 rule 13).
  if not exists (
    select 1 from public.players p
    where p.id = p_from_player_id
      and p.game_id = p_game_id
      and p.status = 'active'
  ) then
    raise exception 'the paying player is not at this table'
      using errcode = 'P0001';
  end if;

  if not exists (
    select 1 from public.players p
    where p.id = p_to_player_id
      and p.game_id = p_game_id
      and p.status = 'active'
  ) then
    raise exception 'the player being paid is not at this table'
      using errcode = 'P0001';
  end if;

  insert into public.transactions (
    game_id, kind, from_player_id, to_player_id, amount, memo,
    idempotency_key, created_by
  )
  values (
    p_game_id, 'pay_player', p_from_player_id, p_to_player_id, p_amount, p_memo,
    p_idempotency_key, v_host
  )
  returning * into v_row;

  -- The game was played, so its `updated_at` moves: the list's "last played".
  update public.games g set updated_at = now() where g.id = p_game_id;

  return jsonb_build_object(
    'transactions', jsonb_build_array(to_jsonb(v_row)),
    'balances', public.game_balances(p_game_id)
  );
end;
$$;

-- The balances of one game, for a function that has already established that the
-- caller owns it. `security definer` for the same reason as the callers: the
-- RPCs run with the caller's authorisation already checked, and they answer with
-- the whole table's balances so the screen can redraw every card at once.
create function public.game_balances(p_game_id uuid)
returns jsonb
language sql
security definer
set search_path = ''
stable
as $$
  select coalesce(jsonb_agg(to_jsonb(b) order by b.player_id), '[]'::jsonb)
  from public.player_balances b
  where b.game_id = p_game_id;
$$;

-- Called by the app only through the RPCs above.
revoke execute on function public.pay_player(uuid, uuid, uuid, bigint, text, text)
  from anon, public;
grant execute on function public.pay_player(uuid, uuid, uuid, bigint, text, text)
  to authenticated;

revoke execute on function public.game_balances(uuid) from anon, public;
grant execute on function public.game_balances(uuid) to authenticated;
