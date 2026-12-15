-- One action on one holding (§2 steps 13–14, §6.7, §9 rules 4, 10, 12).
--
-- The six actions the app offers on an owned space: build a house, build a hotel,
-- sell a house, sell a hotel, mortgage and redeem. Each is one Postgres
-- transaction: the game's row lock, the holding's row lock, the legality checks,
-- one ledger row and the holding's new state — all of it or none of it.
--
-- **The amounts are the board's.** The function takes ids and a version, never an
-- amount: `house_cost` for a build, half of it for a sell, `mortgage_value` for a
-- mortgage, and `mortgage_value` plus 10% for a redeem, all read from
-- `board_spaces` (§9 rule 4).
--
-- **The version is the optimistic lock** (§7, §9 rule 10). The caller sends the
-- `version` it read; if the row has moved on, this raises 23505, which the route
-- maps to §8's 409 conflict. Nothing is ever overwritten silently. The row lock
-- is what makes the check and the write one step, so two writes cannot both see
-- the same version.
--
-- **The rules are here, not in the route.** Building a house or a hotel needs the
-- whole colour group owned, nothing in the group mortgaged, four houses at most,
-- even building, and a hotel only by replacing four houses. Selling is the even
-- version of building. Mortgage needs no houses on the space; redeem needs the
-- space mortgaged. The route repeats none of this — it maps this function's
-- SQLSTATEs and nothing else.
--
-- **SQLSTATEs**, the mapping the routes share (written out in the pay_player
-- migration):
--
--   22023 invalid_parameter_value   -> 400 validation
--   42501 insufficient_privilege    -> 404 not the caller's game (also: no session)
--   P0002 no_data_found             -> 404 missing
--   55000 object_not_in_prerequisite_state -> 409 conflict (the game is not active)
--   23505 unique_violation          -> 409 conflict (a stale version)
--   P0001 raise_exception           -> 422 rule refused
--
-- **Idempotency.** The ledger key is `holding:<holding_id>:<action>:<version>`.
-- The version check happens first, so a replay of a successful action is a stale
-- version and is refused with 409; the key is the backstop for a race and keeps
-- the append-only ledger from ever carrying the same action twice.
--
-- Additive and forward-only: a new function, no table and no column touched.
create function public.apply_holding_action(
  p_game_id uuid,
  p_holding_id uuid,
  p_action text,
  p_version integer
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
  v_kind public.txn_kind;
  v_amount bigint;
  v_houses integer;
  v_mortgaged boolean;
  v_from uuid;
  v_to uuid;
  v_row public.transactions;
  v_idempotency_key text;
  v_group_size integer;
  v_group_owned integer;
  v_group_min integer;
  v_group_max integer;
  v_group_mortgaged integer;
begin
  if v_host is null then
    raise exception 'no session' using errcode = '42501';
  end if;

  if p_game_id is null or p_holding_id is null or p_action is null
     or p_version is null then
    raise exception 'a holding action needs a game, a holding, an action and a version'
      using errcode = '22023';
  end if;

  if p_version < 1 then
    raise exception 'a version is a positive whole number'
      using errcode = '22023';
  end if;

  if p_action not in (
    'build_house', 'sell_house', 'build_hotel',
    'sell_hotel', 'mortgage', 'redeem'
  ) then
    raise exception 'That is not something the unit can do to a space.'
      using errcode = '22023';
  end if;

  -- The game's row lock: status and host are re-read inside the transaction, and
  -- two writes to this game cannot interleave (§9 rules 10 and 13).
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

  -- The holding's row lock: the version cannot move underneath the check below.
  select * into v_holding
  from public.holdings h
  where h.id = p_holding_id
    and h.game_id = p_game_id
  for update;

  if not found then
    raise exception 'no such holding' using errcode = 'P0002';
  end if;

  -- §9 rule 10: a write that read a stale row is refused, never applied blindly.
  if v_holding.version <> p_version then
    raise exception 'That space changed since you looked at it. Reopen it and try again.'
      using errcode = '23505';
  end if;

  if v_holding.owner_player_id is null then
    raise exception 'That space is not owned.' using errcode = 'P0001';
  end if;

  -- The owner is out of the game: they own nothing after a bankruptcy, but the
  -- check holds even if a row ever disagrees with that (§9 rule 13).
  if not exists (
    select 1 from public.players p
    where p.id = v_holding.owner_player_id
      and p.game_id = p_game_id
      and p.status = 'active'
  ) then
    raise exception 'That player is out of the game.' using errcode = 'P0001';
  end if;

  -- The board row for this holding: kind, house cost and mortgage value, all
  -- read here rather than trusted from the request (§9 rule 4).
  select * into v_space
  from public.board_spaces bs
  where bs.id = v_holding.space_id;

  if not found then
    raise exception 'the board has no such space' using errcode = 'P0002';
  end if;

  -- The colour group's standing, for the actions that build or sell on a street.
  if v_space.kind = 'street' then
    select
      count(*)::integer,
      (count(*) filter (where h.owner_player_id = v_holding.owner_player_id))::integer,
      coalesce(min(h.houses), 0)::integer,
      coalesce(max(h.houses), 0)::integer,
      (count(*) filter (where h.mortgaged))::integer
    into v_group_size, v_group_owned, v_group_min, v_group_max, v_group_mortgaged
    from public.holdings h
    join public.board_spaces bs on bs.id = h.space_id
    where h.game_id = p_game_id
      and bs.board_set = v_space.board_set
      and bs.kind = 'street'
      and bs.group_name = v_space.group_name;
  end if;

  v_kind := p_action::public.txn_kind;
  v_houses := v_holding.houses;
  v_mortgaged := v_holding.mortgaged;

  if p_action = 'build_house' then
    if v_space.kind <> 'street' then
      raise exception 'Only a street can have houses on it.' using errcode = 'P0001';
    end if;

    if v_group_size = 0 or v_group_owned <> v_group_size then
      raise exception 'You need every street in the colour group before building.'
        using errcode = 'P0001';
    end if;

    if v_group_mortgaged > 0 then
      raise exception 'You cannot build while a street in the group is mortgaged.'
        using errcode = 'P0001';
    end if;

    if v_holding.houses = 5 then
      raise exception 'That street already has a hotel.' using errcode = 'P0001';
    end if;

    if v_holding.houses >= 4 then
      raise exception 'That street already has four houses — build a hotel instead.'
        using errcode = 'P0001';
    end if;

    -- Even building: the target is the street with the fewest houses.
    if v_holding.houses <> v_group_min then
      raise exception 'Build evenly: every street in the group needs a house first.'
        using errcode = 'P0001';
    end if;

    if v_space.house_cost is null or v_space.house_cost <= 0 then
      raise exception 'That space has no house cost.' using errcode = 'P0001';
    end if;

    v_amount := v_space.house_cost;
    v_houses := v_holding.houses + 1;
    v_from := v_holding.owner_player_id;
    v_to := null;

  elsif p_action = 'build_hotel' then
    if v_space.kind <> 'street' then
      raise exception 'Only a street can have houses on it.' using errcode = 'P0001';
    end if;

    if v_group_size = 0 or v_group_owned <> v_group_size then
      raise exception 'You need every street in the colour group before building.'
        using errcode = 'P0001';
    end if;

    if v_group_mortgaged > 0 then
      raise exception 'You cannot build while a street in the group is mortgaged.'
        using errcode = 'P0001';
    end if;

    if v_holding.houses = 5 then
      raise exception 'That street already has a hotel.' using errcode = 'P0001';
    end if;

    if v_holding.houses <> 4 then
      raise exception 'A hotel replaces four houses, so that street needs four first.'
        using errcode = 'P0001';
    end if;

    -- Every street in the group needs its four before a hotel goes up.
    if v_group_min < 4 then
      raise exception 'Build evenly: every street in the group needs four houses first.'
        using errcode = 'P0001';
    end if;

    if v_space.house_cost is null or v_space.house_cost <= 0 then
      raise exception 'That space has no house cost.' using errcode = 'P0001';
    end if;

    v_amount := v_space.house_cost;
    v_houses := 5;
    v_from := v_holding.owner_player_id;
    v_to := null;

  elsif p_action = 'sell_house' then
    if v_space.kind <> 'street' then
      raise exception 'Only a street can have houses on it.' using errcode = 'P0001';
    end if;

    if v_holding.mortgaged then
      raise exception 'A mortgaged space has no houses to sell.' using errcode = 'P0001';
    end if;

    if v_holding.houses = 5 then
      raise exception 'That is a hotel — sell the hotel instead.' using errcode = 'P0001';
    end if;

    if v_holding.houses < 1 then
      raise exception 'That street has no house to sell.' using errcode = 'P0001';
    end if;

    -- Even selling: the target is the street with the most houses.
    if v_holding.houses <> v_group_max then
      raise exception 'Sell evenly: sell from a street with the most houses first.'
        using errcode = 'P0001';
    end if;

    if v_space.house_cost is null or v_space.house_cost <= 0
       or v_space.house_cost % 2 <> 0 then
      raise exception 'That house cost cannot be halved.' using errcode = 'P0001';
    end if;

    v_amount := v_space.house_cost / 2;
    v_houses := v_holding.houses - 1;
    v_from := null;
    v_to := v_holding.owner_player_id;

  elsif p_action = 'sell_hotel' then
    if v_space.kind <> 'street' then
      raise exception 'Only a street can have houses on it.' using errcode = 'P0001';
    end if;

    if v_holding.mortgaged then
      raise exception 'A mortgaged space has no hotel to sell.' using errcode = 'P0001';
    end if;

    if v_holding.houses <> 5 then
      raise exception 'That street has no hotel to sell.' using errcode = 'P0001';
    end if;

    if v_space.house_cost is null or v_space.house_cost <= 0
       or v_space.house_cost % 2 <> 0 then
      raise exception 'That house cost cannot be halved.' using errcode = 'P0001';
    end if;

    v_amount := v_space.house_cost / 2;
    v_houses := 4;
    v_from := null;
    v_to := v_holding.owner_player_id;

  elsif p_action = 'mortgage' then
    if v_holding.mortgaged then
      raise exception 'That space is already mortgaged.' using errcode = 'P0001';
    end if;

    if v_holding.houses <> 0 then
      raise exception 'A space with houses cannot be mortgaged.' using errcode = 'P0001';
    end if;

    if v_space.mortgage_value is null or v_space.mortgage_value <= 0 then
      raise exception 'That space has no mortgage value.' using errcode = 'P0001';
    end if;

    v_amount := v_space.mortgage_value;
    v_mortgaged := true;
    v_from := null;
    v_to := v_holding.owner_player_id;

  else -- redeem; the membership check above leaves only this one
    if not v_holding.mortgaged then
      raise exception 'That space is not mortgaged.' using errcode = 'P0001';
    end if;

    if v_holding.houses <> 0 then
      raise exception 'A mortgaged space has no houses.' using errcode = 'P0001';
    end if;

    if v_space.mortgage_value is null or v_space.mortgage_value <= 0 then
      raise exception 'That space has no mortgage value.' using errcode = 'P0001';
    end if;

    -- Mortgage value plus 10%, in whole minor units: (value + 9) / 10 is the
    -- integer tenth rounded up, so no numeric ever enters the ledger (§7).
    v_amount := v_space.mortgage_value
      + (v_space.mortgage_value + 9) / 10;
    v_mortgaged := false;
    v_from := v_holding.owner_player_id;
    v_to := null;
  end if;

  v_idempotency_key := 'holding:' || p_holding_id::text || ':'
    || p_action || ':' || p_version::text;

  insert into public.transactions (
    game_id, kind, from_player_id, to_player_id, amount, holding_id,
    idempotency_key, created_by
  )
  values (
    p_game_id, v_kind, v_from, v_to, v_amount, p_holding_id,
    v_idempotency_key, v_host
  )
  returning * into v_row;

  -- The new state. The version trigger bumps `version` (§7, §9 rule 10);
  -- `returning *` is the row after the trigger, so the answer carries the version
  -- the next action must send back.
  update public.holdings h
  set houses = v_houses,
      mortgaged = v_mortgaged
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

revoke execute on function public.apply_holding_action(uuid, uuid, text, integer)
  from anon, public;
grant execute on function public.apply_holding_action(uuid, uuid, text, integer)
  to authenticated;
