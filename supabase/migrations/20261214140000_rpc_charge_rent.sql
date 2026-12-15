-- Charging rent (§2 step 12, §6.8, §9 rules 4, 8, 9, 12).
--
-- One function, one transaction: the game's row lock, the holding's row lock, both
-- players', the amount worked out from the board and the holdings, and one `rent`
-- row written from the payer to the owner — all of it or none of it.
--
-- **The rent is worked out here, from the rows.** Nothing in the request names an
-- amount (§9 rule 4). The function takes ids, the dice total a utility needs and
-- the key the screen used; it reads the street's printed table, the colour
-- group's standing, the railroad count and the utility count from `holdings` and
-- `board_spaces` (§6.8, §9 rule 12). A number typed into the request has nowhere
-- to go.
--
-- **A mortgaged space charges nothing, so it does not charge at all.** §6.8 says a
-- mortgaged space pays no rent, and §2 step 12 says the screen tells the banker
-- that before it offers the button. A direct call to this function is refused with
-- 422 rather than writing a zero row: `transactions.amount` is positive by check,
-- and a zero rent is a ledger line that says something happened when nothing did.
--
-- **The doubling is the printed rule**: an unimproved lot (no houses) is doubled
-- when the owner holds every street in its colour group and none of them is
-- mortgaged. With houses or a hotel the table stands; a mortgaged group member
-- stops the doubling.
--
-- **Idempotency.** The key is the one the screen sends (§8), unique per game
-- (§7), and it is written straight into the row. A key already used is 23505 and
-- the route answers 409: a replayed rent is a second charge the screen must not
-- make, not a write to answer again.
--
-- **SQLSTATEs**, the mapping the routes share (written out in the pay_player
-- migration):
--
--   22023 invalid_parameter_value   -> 400 validation
--   42501 insufficient_privilege    -> 404 not the caller's game (also: no session)
--   P0002 no_data_found             -> 404 missing
--   55000 object_not_in_prerequisite_state -> 409 conflict (the game is not active)
--   23505 unique_violation          -> 409 conflict (the key was already used)
--   P0001 raise_exception           -> 422 rule refused
--
-- Additive and forward-only: a new function, no table and no column touched.
create function public.charge_rent(
  p_game_id uuid,
  p_holding_id uuid,
  p_payer_player_id uuid,
  p_dice_total integer,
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
  v_holding public.holdings;
  v_space public.board_spaces;
  v_payer public.players;
  v_owner public.players;
  v_owner_player_id uuid;
  v_amount bigint;
  v_basis text;
  v_owned integer;
  v_doubled boolean := false;
  v_dice integer := null;
  v_group_size integer;
  v_group_owned integer;
  v_group_mortgaged integer;
  v_row public.transactions;
begin
  -- Who is asking (§9 rules 1, 17). The route checks the session too; this is the
  -- gate that does not depend on the route being right.
  if v_host is null then
    raise exception 'no session' using errcode = '42501';
  end if;

  if p_game_id is null or p_holding_id is null or p_payer_player_id is null then
    raise exception 'charging rent needs a game, a space and a payer'
      using errcode = '22023';
  end if;

  if p_idempotency_key is null
     or length(btrim(p_idempotency_key)) = 0
     or length(p_idempotency_key) > 200 then
    raise exception 'That write needs an idempotency key so a double tap cannot charge twice.'
      using errcode = '22023';
  end if;

  -- The game's row lock: its status and host are re-read inside the transaction,
  -- and two writes to this game cannot interleave (§9 rules 10 and 13).
  select * into v_game from public.games g where g.id = p_game_id for update;

  if not found then
    raise exception 'no such game' using errcode = 'P0002';
  end if;

  if v_game.host_id <> v_host then
    raise exception 'that game belongs to another banker' using errcode = '42501';
  end if;

  if v_game.status <> 'active' then
    raise exception 'the game is not active' using errcode = '55000';
  end if;

  -- A replayed key is a second charge: refuse it, never answer with the first
  -- row and never write it again (§7's unique key, §8's 409).
  if exists (
    select 1 from public.transactions t
    where t.game_id = p_game_id
      and t.idempotency_key = p_idempotency_key
  ) then
    raise exception 'That rent was already charged.'
      using errcode = '23505';
  end if;

  -- The holding's row lock: its owner, houses and mortgage cannot move under the
  -- rule below, and two rents on the same space are serialised.
  select * into v_holding
  from public.holdings h
  where h.id = p_holding_id
    and h.game_id = p_game_id
  for update;

  if not found then
    raise exception 'no such holding' using errcode = 'P0002';
  end if;

  v_owner_player_id := v_holding.owner_player_id;

  if v_owner_player_id is null then
    raise exception 'Nobody owns that space, so there is no rent to collect.'
      using errcode = 'P0001';
  end if;

  if v_owner_player_id = p_payer_player_id then
    raise exception 'A player cannot pay rent to themselves.'
      using errcode = 'P0001';
  end if;

  if v_holding.mortgaged then
    raise exception 'That space is mortgaged, so no rent is due.'
      using errcode = 'P0001';
  end if;

  -- Both players are locked and re-read: the payer is at this table and not out,
  -- and the owner is too (§9 rule 13).
  select * into v_payer
  from public.players p
  where p.id = p_payer_player_id
    and p.game_id = p_game_id
  for update;

  if not found or v_payer.status <> 'active' then
    raise exception 'That player cannot pay rent — they are not at this table, or are out.'
      using errcode = 'P0001';
  end if;

  select * into v_owner
  from public.players p
  where p.id = v_owner_player_id
    and p.game_id = p_game_id
  for update;

  if not found or v_owner.status <> 'active' then
    raise exception 'The owner is not at this table.'
      using errcode = 'P0001';
  end if;

  -- The board row: the printed table and the kind, read here and never from the
  -- request (§9 rule 4).
  select * into v_space
  from public.board_spaces bs
  where bs.id = v_holding.space_id;

  if not found then
    raise exception 'the board has no such space' using errcode = 'P0002';
  end if;

  if v_space.kind = 'street' then
    v_basis := 'street';

    -- The colour group's standing, the same question `groupStanding` asks in
    -- `lib/rent.ts`: how many streets there are, how many this owner holds, and
    -- whether any of them is mortgaged.
    select
      count(*)::integer,
      (count(*) filter (where h.owner_player_id = v_owner_player_id))::integer,
      (count(*) filter (where h.mortgaged))::integer
    into v_group_size, v_group_owned, v_group_mortgaged
    from public.holdings h
    join public.board_spaces bs on bs.id = h.space_id
    where h.game_id = p_game_id
      and bs.board_set = v_space.board_set
      and bs.kind = 'street'
      and bs.group_name = v_space.group_name;

    -- §6.8: doubled only on an unimproved lot, with the whole group held and
    -- nothing in it mortgaged.
    v_doubled :=
      v_holding.houses = 0
      and v_group_size > 0
      and v_group_owned = v_group_size
      and v_group_mortgaged = 0;

    v_owned := v_group_owned;

    -- The printed table, indexed by houses with 5 meaning a hotel (§7).
    v_amount := case v_holding.houses
      when 0 then v_space.rent_base
      when 1 then v_space.rent_1
      when 2 then v_space.rent_2
      when 3 then v_space.rent_3
      when 4 then v_space.rent_4
      when 5 then v_space.rent_hotel
    end;

    if v_amount is null or v_amount <= 0 then
      raise exception 'The board is missing that street''s rent. Try again in a moment.'
        using errcode = 'P0001';
    end if;

    if v_doubled then
      v_amount := v_amount * 2;
    end if;

  elsif v_space.kind = 'railroad' then
    v_basis := 'railroad';

    select count(*)::integer into v_owned
    from public.holdings h
    join public.board_spaces bs on bs.id = h.space_id
    where h.game_id = p_game_id
      and bs.kind = 'railroad'
      and h.owner_player_id = v_owner_player_id;

    -- §6.8: 25 / 50 / 100 / 200 by how many of the four the owner holds, in
    -- minor units. The count is capped at four.
    v_amount := case least(v_owned, 4)
      when 1 then 2500
      when 2 then 5000
      when 3 then 10000
      when 4 then 20000
    end;

    if v_amount is null or v_amount <= 0 then
      raise exception 'Nobody holds enough railroads for that rent.'
        using errcode = 'P0001';
    end if;

  elsif v_space.kind = 'utility' then
    v_basis := 'utility';

    select count(*)::integer into v_owned
    from public.holdings h
    join public.board_spaces bs on bs.id = h.space_id
    where h.game_id = p_game_id
      and bs.kind = 'utility'
      and h.owner_player_id = v_owner_player_id;

    -- A utility's rent has no column to read: it is the dice total times four,
    -- or ten when the owner holds both (§6.8). The route asks for it; a direct
    -- call without one is a 400.
    if p_dice_total is null or p_dice_total < 2 or p_dice_total > 12 then
      raise exception 'A utility''s rent is the dice total times four, so enter a total of 2 to 12.'
        using errcode = '22023';
    end if;

    v_dice := p_dice_total;
    v_amount := p_dice_total::bigint
      * (case when v_owned >= 2 then 10 else 4 end)
      * 100;

    -- `p_dice_total` is ignored for a street or a railroad: this branch is the
    -- only place it is read.

  else
    raise exception 'That space does not charge rent.'
      using errcode = 'P0001';
  end if;

  -- §9 rule 9's ceiling, applied to the worked-out amount as well as to a typed
  -- one: the ledger's own check is the backstop, and this is the sentence.
  if v_amount is null or v_amount <= 0 then
    raise exception 'That rent is not an amount the unit can charge.'
      using errcode = 'P0001';
  end if;

  if v_amount > 100000000 then
    raise exception 'That is more than the unit can move at once: 1,000,000.00 at most.'
      using errcode = 'P0001';
  end if;

  -- One row, both ends on it: the payer is debited and the owner credited by the
  -- same movement (§7, §6.8). `created_by` is the session's `sub`, never an
  -- argument (§9 rule 16).
  insert into public.transactions (
    game_id, kind, from_player_id, to_player_id, amount, holding_id,
    idempotency_key, created_by
  )
  values (
    p_game_id, 'rent', p_payer_player_id, v_owner_player_id, v_amount,
    p_holding_id, p_idempotency_key, v_host
  )
  returning * into v_row;

  -- The game was played, so its `updated_at` moves: the list's "last played".
  update public.games g set updated_at = now() where g.id = p_game_id;

  -- The amount, how it was reached, and the row (§8's `RentResult`). The working
  -- keys are the contract's camelCase (`RentWorking`), inside a snake_case row.
  return jsonb_build_object(
    'rent', v_amount,
    'working', jsonb_build_object(
      'basis', v_basis,
      'ownedInGroup', v_owned,
      'doubled', v_doubled,
      'diceTotal', v_dice
    ),
    'transaction', to_jsonb(v_row)
  );
end;
$$;

revoke execute on function public.charge_rent(uuid, uuid, uuid, integer, text)
  from anon, public;
grant execute on function public.charge_rent(uuid, uuid, uuid, integer, text)
  to authenticated;
