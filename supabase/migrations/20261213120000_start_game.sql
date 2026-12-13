-- Starting a game: the status and the property, in one transaction.
--
-- **Why a function.** Starting seeds one unowned holding per ownable space (§2
-- step 5) *and* moves the game from `setup` to `active`. Those are one step, but
-- they were two writes from the route — and the two orders are both wrong. Seeding
-- first is refused outright: `holdings` may be written only while the game is
-- `active` (§7), so the insert violates the policy every time, which is the
-- failure the product owner's click found. Flipping the status first is not
-- atomic: if the seeding then fails, the game is `active` with no property at all.
--
-- In one function there is no window between the two. Either the game is started
-- and every ownable space has its holding, or nothing happened — which is what
-- §9 rule 11 asks of a multi-row write, and the reason it asks it.
--
-- The policy is **not** relaxed to make this work: §7 says holdings are written
-- only while the game is active, and widening that to `setup` would let a client
-- seed property into a game nobody has started.
--
-- Additive and forward-only: a new function, no table and no column touched.

-- Returns nothing on purpose. PostgREST's shape for a set-returning function is
-- an array and for a composite an object, and the client here carries no
-- generated types to tell the two apart; the route reads the game back through
-- the same typed query it used to find it. One extra read, no shape guessing.
create function public.start_game(p_game_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_host text := auth.jwt() ->> 'sub';
  v_game public.games;
  v_seeded integer;
begin
  if v_host is null then
    raise exception 'no session' using errcode = '42501';
  end if;

  if p_game_id is null then
    raise exception 'starting a game needs the game'
      using errcode = '22023';
  end if;

  -- The game's row lock, so two starts cannot both find `setup` and both seed.
  select * into v_game from public.games g where g.id = p_game_id for update;

  if not found then
    raise exception 'no such game' using errcode = 'P0002';
  end if;

  if v_game.host_id <> v_host then
    raise exception 'that game belongs to another banker'
      using errcode = '42501';
  end if;

  -- Starting is once. An `active` game has its property already, and an ended
  -- one is frozen (§9 rule 21); the route writes the message for either.
  if v_game.status <> 'setup' then
    raise exception 'the game is not in setup' using errcode = '55000';
  end if;

  -- One row per ownable space of this game's board. The three kinds are the
  -- contract's own (§7, and the same three `lib/games.ts` lists for the screen);
  -- a plain insert, with no `on conflict`, because a half-seeded game must fail
  -- loudly rather than quietly start with property missing.
  insert into public.holdings (game_id, space_id, owner_player_id, houses, mortgaged)
  select p_game_id, bs.id, null, 0, false
  from public.board_spaces bs
  where bs.board_set = v_game.board_set
    and bs.kind in ('street', 'railroad', 'utility');

  get diagnostics v_seeded = row_count;

  if v_seeded = 0 then
    -- No ownable spaces is not a game anybody can play: refuse rather than start
    -- one, and roll back the holdings with it.
    raise exception 'that board has no ownable spaces to seed'
      using errcode = 'P0001';
  end if;

  update public.games
  set status = 'active'
  where id = p_game_id;
end;
$$;

revoke execute on function public.start_game(uuid) from anon, public;
grant execute on function public.start_game(uuid) to authenticated;
