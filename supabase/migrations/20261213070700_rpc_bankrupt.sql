-- Bankruptcy (§6.9, §9 rule 11).
--
-- One atomic operation: the cash moves, every space the player owns moves with
-- its houses, and the player is marked out. All of it in one transaction — there
-- is no state in which the money has moved and the property has not.
--
-- What "the creditor absorbs a negative balance" means here (§6.9). The ledger is
-- the only place money can move, so the debt is written rather than assumed:
--
--   balance > 0            -> one row, the player pays the creditor (or the bank)
--   balance < 0, creditor  -> one row, the creditor pays the player the shortfall,
--   is a player               which leaves the outgoing player at zero and charges
--                             the creditor for the debt they took on
--   balance < 0, the bank  -> no row: the bank has no balance to move, and the
--                             player goes out with their negative balance shown
--   balance = 0            -> no row: there is nothing to move
--
-- If the creditor is the bank the spaces become unowned and the houses are simply
-- gone; if the creditor is a player the houses stay on the property (§6.9).
--
-- SQLSTATE mapping is the one in the pay_player migration.
--
-- **Idempotency.** A repeat with the same key finds the batch and returns it. A
-- bankruptcy that moved no cash and moved no property has no row to be recognised
-- by, so a repeat in that one case is refused as "already out" rather than
-- answered with the first result: the player is out either way, and the button
-- disables while it is in flight (§9 rule 7).
create function public.bankrupt_player(
  p_game_id uuid,
  p_player_id uuid,
  p_creditor_player_id uuid,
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
  v_batch_id uuid;
  v_cash jsonb;
  v_moved jsonb;
  v_balance bigint;
begin
  if v_host is null then
    raise exception 'no session' using errcode = '42501';
  end if;

  if p_player_id is null then
    raise exception 'bankruptcy needs the player going out'
      using errcode = '22023';
  end if;

  if p_idempotency_key is null or length(p_idempotency_key) = 0 then
    raise exception 'a bankruptcy needs an idempotency key'
      using errcode = '22023';
  end if;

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

  v_batch_id := md5(p_game_id::text || '|' || p_idempotency_key)::uuid;

  select coalesce(jsonb_agg(to_jsonb(t) order by t.created_at), '[]'::jsonb)
  into v_cash
  from public.transactions t
  where t.game_id = p_game_id
    and t.batch_id = v_batch_id;

  if jsonb_array_length(v_cash) > 0 then
    return jsonb_build_object(
      'transactions', v_cash,
      'holdings', public.player_holdings(p_game_id, p_player_id),
      'balances', public.game_balances(p_game_id)
    );
  end if;

  if not exists (
    select 1 from public.players p
    where p.id = p_player_id
      and p.game_id = p_game_id
      and p.status = 'active'
  ) then
    raise exception 'that player is not at this table, or is already out'
      using errcode = 'P0001';
  end if;

  if p_creditor_player_id is not null then
    if p_creditor_player_id = p_player_id then
      raise exception 'a player cannot be their own creditor'
        using errcode = '22023';
    end if;

    if not exists (
      select 1 from public.players p
      where p.id = p_creditor_player_id
        and p.game_id = p_game_id
        and p.status = 'active'
    ) then
      raise exception 'the creditor is not at this table'
        using errcode = 'P0001';
    end if;
  end if;

  select b.balance into v_balance
  from public.player_balances b
  where b.player_id = p_player_id;

  if v_balance > 0 then
    insert into public.transactions (
      game_id, kind, from_player_id, to_player_id, amount,
      batch_id, idempotency_key, created_by
    )
    values (
      p_game_id, 'bankruptcy', p_player_id, p_creditor_player_id, v_balance,
      v_batch_id, p_idempotency_key, v_host
    );
  elsif v_balance < 0 and p_creditor_player_id is not null then
    insert into public.transactions (
      game_id, kind, from_player_id, to_player_id, amount,
      batch_id, idempotency_key, created_by
    )
    values (
      p_game_id, 'bankruptcy', p_creditor_player_id, p_player_id, -v_balance,
      v_batch_id, p_idempotency_key, v_host
    );
  end if;

  -- Every space the player owns moves to the creditor, houses and all. To the
  -- bank, the space is unowned and the houses are gone (§6.9).
  with moved as (
    update public.holdings h
    set owner_player_id = p_creditor_player_id,
        houses = case when p_creditor_player_id is null then 0 else h.houses end
    where h.game_id = p_game_id
      and h.owner_player_id = p_player_id
    returning *
  )
  select coalesce(jsonb_agg(to_jsonb(m)), '[]'::jsonb) into v_moved from moved m;

  update public.players p
  set status = 'bankrupt',
      bankrupt_to_player_id = p_creditor_player_id
  where p.id = p_player_id;

  update public.games g set updated_at = now() where g.id = p_game_id;

  select coalesce(jsonb_agg(to_jsonb(t) order by t.created_at), '[]'::jsonb)
  into v_cash
  from public.transactions t
  where t.game_id = p_game_id
    and t.batch_id = v_batch_id;

  return jsonb_build_object(
    'transactions', v_cash,
    'holdings', v_moved,
    'balances', public.game_balances(p_game_id)
  );
end;
$$;

-- The holdings a player owned, for the repeat path above: after the first run
-- they belong to the creditor, so the batch alone cannot answer "what moved".
create function public.player_holdings(p_game_id uuid, p_player_id uuid)
returns jsonb
language sql
security definer
set search_path = ''
stable
as $$
  select coalesce(jsonb_agg(to_jsonb(h) order by h.space_id), '[]'::jsonb)
  from public.holdings h
  where h.game_id = p_game_id
    and h.owner_player_id = p_player_id;
$$;

revoke execute on function public.bankrupt_player(uuid, uuid, uuid, text)
  from anon, public;
grant execute on function public.bankrupt_player(uuid, uuid, uuid, text)
  to authenticated;

revoke execute on function public.player_holdings(uuid, uuid) from anon, public;
grant execute on function public.player_holdings(uuid, uuid) to authenticated;
