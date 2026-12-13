-- The collect batch (§2 step 10, §9 rule 11).
--
-- Several payers, one collector, one batch: one row per payer, each with both
-- ends on it (`from` the payer, `to` the collector, §7), all sharing a
-- `batch_id`. The collector's balance rises by the sum of the rows, which is the
-- whole accumulated amount, and every row is written or none is.
--
-- `p_payers` is `jsonb` — `[{"playerId": "...", "amount": 12345}, …]` — so the
-- arguments stay parameterised. No SQL is built from a string anywhere (§9
-- rule 16).
--
-- SQLSTATE mapping is the one in the pay_player migration.
--
-- **Idempotency.** `idempotency_key` is unique per `(game_id, key)` (§7), so a
-- batch of N rows cannot all carry the client's key. Each row therefore carries a
-- key derived from it — `key || ':' || payer_id` — and the batch id is derived
-- the same way, `md5(game_id || '|' || key)`. Both are deterministic, so a repeat
-- of the same request finds the same batch and returns it instead of charging
-- again (§9 rule 7).
create function public.collect_from_players(
  p_game_id uuid,
  p_collector_player_id uuid,
  p_payers jsonb,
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
  v_batch_id uuid;
  v_existing jsonb;
  v_rows jsonb;
  v_payer jsonb;
  v_payer_id uuid;
  v_amount bigint;
  v_seen uuid[] := array[]::uuid[];
begin
  if v_host is null then
    raise exception 'no session' using errcode = '42501';
  end if;

  if p_collector_player_id is null then
    raise exception 'a collect needs the player collecting'
      using errcode = '22023';
  end if;

  if p_payers is null
     or jsonb_typeof(p_payers) <> 'array'
     or jsonb_array_length(p_payers) = 0 then
    raise exception 'a collect needs at least one payer'
      using errcode = '22023';
  end if;

  if p_idempotency_key is null or length(p_idempotency_key) = 0 then
    raise exception 'a collect needs an idempotency key'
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

  -- A repeat of this exact collect: return what it wrote the first time.
  select coalesce(jsonb_agg(to_jsonb(t) order by t.created_at), '[]'::jsonb)
  into v_existing
  from public.transactions t
  where t.game_id = p_game_id
    and t.batch_id = v_batch_id;

  if jsonb_array_length(v_existing) > 0 then
    return jsonb_build_object(
      'transactions', v_existing,
      'balances', public.game_balances(p_game_id)
    );
  end if;

  if not exists (
    select 1 from public.players p
    where p.id = p_collector_player_id
      and p.game_id = p_game_id
      and p.status = 'active'
  ) then
    raise exception 'the player collecting is not at this table'
      using errcode = 'P0001';
  end if;

  -- One row per payer. Every check raises, and a raise rolls the whole function
  -- back, so a bad payer anywhere in the list leaves no rows at all.
  for v_payer in select * from jsonb_array_elements(p_payers) loop
    v_payer_id := (v_payer ->> 'playerId')::uuid;
    v_amount := (v_payer ->> 'amount')::bigint;

    if v_payer_id is null then
      raise exception 'every payer in a collect needs a player'
        using errcode = '22023';
    end if;

    if v_payer_id = p_collector_player_id then
      raise exception 'a player cannot collect from themselves'
        using errcode = '22023';
    end if;

    if v_amount is null or v_amount <= 0 or v_amount > 100000000 then
      raise exception 'every amount must be between 0.01 and 1000000.00'
        using errcode = '22023';
    end if;

    if v_payer_id = any (v_seen) then
      raise exception 'a player appears twice in one collect'
        using errcode = '22023';
    end if;

    v_seen := v_seen || v_payer_id;

    if not exists (
      select 1 from public.players p
      where p.id = v_payer_id
        and p.game_id = p_game_id
        and p.status = 'active'
    ) then
      raise exception 'a payer is not at this table'
        using errcode = 'P0001';
    end if;

    insert into public.transactions (
      game_id, kind, from_player_id, to_player_id, amount, memo,
      batch_id, idempotency_key, created_by
    )
    values (
      p_game_id, 'collect', v_payer_id, p_collector_player_id, v_amount, p_memo,
      v_batch_id, p_idempotency_key || ':' || v_payer_id::text, v_host
    );
  end loop;

  update public.games g set updated_at = now() where g.id = p_game_id;

  select coalesce(jsonb_agg(to_jsonb(t) order by t.created_at), '[]'::jsonb)
  into v_rows
  from public.transactions t
  where t.game_id = p_game_id
    and t.batch_id = v_batch_id;

  return jsonb_build_object(
    'transactions', v_rows,
    'balances', public.game_balances(p_game_id)
  );
end;
$$;

revoke execute on function public.collect_from_players(uuid, uuid, jsonb, text, text)
  from anon, public;
grant execute on function public.collect_from_players(uuid, uuid, jsonb, text, text)
  to authenticated;
