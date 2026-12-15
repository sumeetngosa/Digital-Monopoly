-- Reversing a transaction (§6.6, §9 rules 6, 7, 11).
--
-- The ledger is append-only (§7, §9 rule 6): a wrong entry is not deleted, it is
-- answered by a new `reversal` row that is its exact opposite and links to it
-- with `reverses_transaction_id`. The original stays visible. `reverses_transaction_id`
-- is unique, so a row can be reversed once.
--
-- **A batch reverses whole.** A collect writes several rows sharing a
-- `batch_id`; reversing any one of them writes one reversal for every row in
-- that batch, in this one transaction. A row without a batch reverses alone.
--
-- **Idempotency.** The reversal rows share a new batch id derived from the game
-- and the client's key, `md5(game_id || '|' || key)`, the way a collect's batch
-- is derived; each row's key is derived from the client's, `key || ':' ||
-- original_id`, because the key is unique per game and a batch writes several
-- rows. A repeat of the same key finds that batch and returns it instead of
-- writing a second reversal (§9 rule 7).
--
-- **Locking.** The transaction's game is found from the row itself; the game is
-- locked first and its host and `active` status are re-read inside the
-- transaction (§9 rules 1, 13, 21), then the original row is locked. The game
-- lock serialises two reversals of the same row and the order is fixed, so
-- there is no window in which both see the row unreversed and both write.
--
-- **What is not undone.** A reversal moves money the other way; it does not
-- un-assign property. §6.6 asks for a linked opposite entry, and that is what
-- this writes — the money row, with the original's `holding_id` kept for
-- context. Correcting an ownership mistake is a different call.
--
-- **SQLSTATEs**, the mapping the routes share (written out in the pay_player
-- migration):
--
--   22023 invalid_parameter_value   -> 400 validation
--   42501 insufficient_privilege    -> 404 not the caller's game (also: no session)
--   P0002 no_data_found             -> 404 missing
--   55000 object_not_in_prerequisite_state -> 409 conflict (the game is not active)
--   23505 unique_violation          -> 409 conflict (already reversed, or the key)
--   P0001 raise_exception           -> 422 rule refused (a reversal of a reversal)
--
-- Additive and forward-only: a new function, no table and no column touched.
create function public.reverse_transaction(
  p_transaction_id uuid,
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
  v_original public.transactions;
  v_source public.transactions;
  v_game_id uuid;
  v_batch_id uuid;
  v_existing jsonb;
  v_rows jsonb;
  v_count integer := 0;
begin
  -- Who is asking (§9 rules 1, 17).
  if v_host is null then
    raise exception 'no session' using errcode = '42501';
  end if;

  if p_transaction_id is null then
    raise exception 'a reversal needs the entry it corrects' using errcode = '22023';
  end if;

  if p_idempotency_key is null
     or length(btrim(p_idempotency_key)) = 0
     or length(p_idempotency_key) > 200 then
    raise exception 'That write needs an idempotency key so a double tap cannot reverse twice.'
      using errcode = '22023';
  end if;

  -- The row's game, from the row itself. Nothing about the game is trusted from
  -- the request (§9 rule 1).
  select t.game_id into v_game_id
  from public.transactions t
  where t.id = p_transaction_id;

  if not found then
    raise exception 'no such transaction' using errcode = 'P0002';
  end if;

  -- The game's row lock: host and status are re-read inside the transaction, and
  -- two writes to this game cannot interleave (§9 rules 10, 13 and 21).
  select * into v_game from public.games g where g.id = v_game_id for update;

  if not found then
    raise exception 'no such game' using errcode = 'P0002';
  end if;

  if v_game.host_id <> v_host then
    raise exception 'that game belongs to another banker' using errcode = '42501';
  end if;

  if v_game.status <> 'active' then
    raise exception 'the game is not active' using errcode = '55000';
  end if;

  -- The original, locked under the game lock. A row in another game is the same
  -- 404 as one that does not exist: the route never says whose it is.
  select * into v_original
  from public.transactions t
  where t.id = p_transaction_id
    and t.game_id = v_game_id
  for update;

  if not found then
    raise exception 'no such transaction' using errcode = 'P0002';
  end if;

  -- A repeat of this exact reversal: the batch id is the key, so find the batch
  -- it wrote and return it (§9 rule 7). This comes before the "already
  -- reversed" check, because after the first run the original *is* reversed.
  v_batch_id := md5(v_game_id::text || '|' || p_idempotency_key)::uuid;

  select coalesce(jsonb_agg(to_jsonb(t) order by t.created_at, t.id), '[]'::jsonb)
  into v_existing
  from public.transactions t
  where t.game_id = v_game_id
    and t.batch_id = v_batch_id;

  if jsonb_array_length(v_existing) > 0 then
    return jsonb_build_object(
      'transactions', v_existing,
      'balances', public.game_balances(v_game_id)
    );
  end if;

  -- §6.6: a correction cannot itself be corrected.
  if v_original.kind = 'reversal' then
    raise exception 'A correction cannot itself be corrected.' using errcode = 'P0001';
  end if;

  -- §6.6: a row is reversed once. The unique constraint is the backstop; this is
  -- the sentence that reaches the table.
  if exists (
    select 1 from public.transactions r
    where r.reverses_transaction_id = p_transaction_id
  ) then
    raise exception 'That entry has already been reversed.' using errcode = '23505';
  end if;

  -- The originals to reverse: every row of the original's batch, or the one row
  -- when it has no batch. Ordered, so two reversals cannot deadlock on each
  -- other (the game lock already serialises them).
  for v_source in
    select * from public.transactions t
    where t.game_id = v_game_id
      and (
        (v_original.batch_id is not null and t.batch_id = v_original.batch_id)
        or (v_original.batch_id is null and t.id = p_transaction_id)
      )
    order by t.created_at, t.id
  loop
    v_count := v_count + 1;

    if v_source.kind = 'reversal' then
      raise exception 'A correction cannot itself be corrected.' using errcode = 'P0001';
    end if;

    if exists (
      select 1 from public.transactions r
      where r.reverses_transaction_id = v_source.id
    ) then
      raise exception 'That entry has already been reversed.' using errcode = '23505';
    end if;

    -- The exact opposite: the ends swap, the amount stays (§6.6). The original's
    -- holding is kept for context; the key is derived per original because §7
    -- makes a key unique per game and a batch writes several rows.
    insert into public.transactions (
      game_id, kind, from_player_id, to_player_id, amount, holding_id,
      batch_id, memo, reverses_transaction_id, idempotency_key, created_by
    )
    values (
      v_game_id, 'reversal', v_source.to_player_id, v_source.from_player_id,
      v_source.amount, v_source.holding_id, v_batch_id, null, v_source.id,
      p_idempotency_key || ':' || v_source.id::text, v_host
    );
  end loop;

  if v_count = 0 then
    -- The row vanished between the two reads: a broken game, not a refusal.
    raise exception 'no such transaction' using errcode = 'P0002';
  end if;

  update public.games g set updated_at = now() where g.id = v_game_id;

  select coalesce(jsonb_agg(to_jsonb(t) order by t.created_at, t.id), '[]'::jsonb)
  into v_rows
  from public.transactions t
  where t.game_id = v_game_id
    and t.batch_id = v_batch_id;

  return jsonb_build_object(
    'transactions', v_rows,
    'balances', public.game_balances(v_game_id)
  );
end;
$$;

revoke execute on function public.reverse_transaction(uuid, text) from anon, public;
grant execute on function public.reverse_transaction(uuid, text) to authenticated;
