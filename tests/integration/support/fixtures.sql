-- Test data for the integration layer, applied after the migrations by
-- `scripts/integration-test.sh`. Two bankers, so a route can be exercised by the
-- one it belongs to and refused for the other.

-- Four games, one per state a route cares about. Named for what they are, so a
-- test reads the state it needs rather than depending on the order of the file.
--
--   gs…  in setup, empty          — starting a game
--   gf…  in setup, eight players  — a ninth player, and a duplicate name
--   ga…  active, eight players    — money, and a collect
--   gb…  user_b's, in setup       — another banker's game; money refused
insert into public.games (id, host_id, name, board_set, status)
values
  ('11111111-1111-1111-1111-111111111111', 'user_a', 'Waiting to start', 'us', 'setup'),
  ('33333333-3333-3333-3333-333333333333', 'user_a', 'Full table',       'us', 'setup'),
  ('55555555-5555-5555-5555-555555555555', 'user_a', 'A game in play',   'us', 'active'),
  ('22222222-2222-2222-2222-222222222222', 'user_b', 'Sunday game',      'uk', 'setup');

-- Eight players in each of the two that hold a table, so the ninth is refused by
-- the database's own trigger.
insert into public.players (id, game_id, name, token, colour, sort_order)
select
  (prefix.value || lpad(seat::text, 12, '0'))::uuid,  -- uuid's last group is 12
  prefix.game_id,
  case seat
    when 1 then 'Alice' when 2 then 'Bob' when 3 then 'Priya' when 4 then 'Dan'
    when 5 then 'Eve'   when 6 then 'Frank' when 7 then 'Grace' else 'Hana'
  end,
  'token ' || seat,
  '#4FB477',
  seat - 1
from generate_series(1, 8) as seat
cross join (values
  ('aaaaaaaa-0000-0000-0000-', '33333333-3333-3333-3333-333333333333'::uuid),
  ('cccccccc-0000-0000-0000-', '55555555-5555-5555-5555-555555555555'::uuid)
) as prefix(value, game_id);

insert into public.players (id, game_id, name, token, colour, sort_order)
values
  ('bbbbbbbb-0000-0000-0000-000000000001', '22222222-2222-2222-2222-222222222222', 'Carol', 'battleship', '#2E9E5B', 0);
