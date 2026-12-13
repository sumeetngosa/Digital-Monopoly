-- The five enums of §7.
--
-- Enums rather than text with a check: the set of values is part of the contract,
-- so a typo in a route becomes a database error instead of a row nobody can read
-- back. Adding a value later is additive (`alter type ... add value`), which
-- suits forward-only migrations.
--
-- Values are listed in §7's order.

create type public.board_set as enum ('us', 'uk');

create type public.game_status as enum ('setup', 'active', 'ended');

create type public.player_status as enum ('active', 'bankrupt');

create type public.space_kind as enum (
  'go',
  'street',
  'railroad',
  'utility',
  'tax',
  'card',
  'jail',
  'free_parking',
  'go_to_jail'
);

create type public.txn_kind as enum (
  'pay_in',
  'pay_bank',
  'pay_player',
  'collect',
  'rent',
  'buy_property',
  'build_house',
  'sell_house',
  'build_hotel',
  'sell_hotel',
  'mortgage',
  'redeem',
  'bankruptcy',
  'reversal'
);
