-- The 40 spaces of each set, for every environment (§6.7, §4).
--
-- Seeded by a migration rather than by hand or at runtime, so local, staging and
-- production hold the same prices (CLAUDE.md, §4). Both sets are here because a
-- game picks one when it is created and cannot change it afterwards (§6.2).
--
-- **The numbers.** §6.7 gives four anchors — Mediterranean Avenue and Old Kent
-- Road at 60, Boardwalk and Mayfair at 400 — and the rule that the two editions
-- are *positionally identical*: the same price, the same rent table and the same
-- house cost at every `space_index`. The rest of the table is the standard
-- published one. Every amount is `bigint` minor units, so 60.00 is 6000 and a
-- rent of 2 is 200.
--
-- `mortgage_value` is half the price "as printed" (§7), which the checks behind
-- this migration assert, so a typo in either column cannot survive.
--
-- Railroads and utilities carry **null in every rent column**: their rent is a
-- rule, not a table (§6.8). So do the non-ownable spaces, which have no price
-- either. Tax amounts and the jail fine are not stored anywhere: the banker keys
-- the amount and §6.4's flows take it from the keypad.
--
-- The US set is written out in full — it is the source of truth for the numbers —
-- and the UK set is built from it by joining the 40 UK names on `space_index`.
-- That is §6.7's "only the names differ" expressed in the data itself: the two
-- sets cannot drift apart in price, rent or house cost, because the UK rows take
-- those columns from the US rows rather than repeating them.

insert into public.board_spaces (
  id, board_set, space_index, name, kind, group_name,
  price, house_cost, mortgage_value,
  rent_base, rent_1, rent_2, rent_3, rent_4, rent_hotel
)
select
  'us:' || lpad(s.space_index::text, 2, '0'),
  'us',
  s.space_index,
  s.name,
  s.kind::public.space_kind,
  s.group_name,
  s.price,
  s.house_cost,
  s.mortgage_value,
  s.rent_base,
  s.rent_1,
  s.rent_2,
  s.rent_3,
  s.rent_4,
  s.rent_hotel
from (values
  -- index, name,                  kind,          group,       price, house, mortgage, base,  1h,    2h,    3h,     4h,      hotel
  ( 0, 'GO',                       'go',          null,        null,  null,  null,     null,  null,  null,  null,   null,    null),
  ( 1, 'Mediterranean Avenue',     'street',      'Brown',     6000,  5000,  3000,     200,   1000,  3000,  9000,   16000,   25000),
  ( 2, 'Community Chest',          'card',        null,        null,  null,  null,     null,  null,  null,  null,   null,    null),
  ( 3, 'Baltic Avenue',            'street',      'Brown',     6000,  5000,  3000,     400,   2000,  6000,  18000,  32000,   45000),
  ( 4, 'Income Tax',               'tax',         null,        null,  null,  null,     null,  null,  null,  null,   null,    null),
  ( 5, 'Reading Railroad',         'railroad',    'Station',   20000, null,  10000,    null,  null,  null,  null,   null,    null),
  ( 6, 'Oriental Avenue',          'street',      'Light Blue',10000, 5000,  5000,     600,   3000,  9000,  27000,  40000,   55000),
  ( 7, 'Chance',                   'card',        null,        null,  null,  null,     null,  null,  null,  null,   null,    null),
  ( 8, 'Vermont Avenue',           'street',      'Light Blue',10000, 5000,  5000,     600,   3000,  9000,  27000,  40000,   55000),
  ( 9, 'Connecticut Avenue',       'street',      'Light Blue',12000, 5000,  6000,     800,   4000,  10000, 30000,  45000,   60000),
  (10, 'Jail / Just Visiting',     'jail',        null,        null,  null,  null,     null,  null,  null,  null,   null,    null),
  (11, 'St. Charles Place',        'street',      'Pink',      14000, 10000, 7000,     1000,  5000,  15000, 45000,  62500,   75000),
  (12, 'Electric Company',         'utility',     'Utility',   15000, null,  7500,     null,  null,  null,  null,   null,    null),
  (13, 'States Avenue',            'street',      'Pink',      14000, 10000, 7000,     1000,  5000,  15000, 45000,  62500,   75000),
  (14, 'Virginia Avenue',          'street',      'Pink',      16000, 10000, 8000,     1200,  6000,  18000, 50000,  70000,   90000),
  (15, 'Pennsylvania Railroad',    'railroad',    'Station',   20000, null,  10000,    null,  null,  null,  null,   null,    null),
  (16, 'St. James Place',          'street',      'Orange',    18000, 10000, 9000,     1400,  7000,  20000, 55000,  75000,   95000),
  (17, 'Community Chest',          'card',        null,        null,  null,  null,     null,  null,  null,  null,   null,    null),
  (18, 'Tennessee Avenue',         'street',      'Orange',    18000, 10000, 9000,     1400,  7000,  20000, 55000,  75000,   95000),
  (19, 'New York Avenue',          'street',      'Orange',    20000, 10000, 10000,    1600,  8000,  22000, 60000,  80000,   100000),
  (20, 'Free Parking',             'free_parking',null,        null,  null,  null,     null,  null,  null,  null,   null,    null),
  (21, 'Kentucky Avenue',          'street',      'Red',       22000, 15000, 11000,    1800,  9000,  25000, 70000,  87500,   105000),
  (22, 'Chance',                   'card',        null,        null,  null,  null,     null,  null,  null,  null,   null,    null),
  (23, 'Indiana Avenue',           'street',      'Red',       22000, 15000, 11000,    1800,  9000,  25000, 70000,  87500,   105000),
  (24, 'Illinois Avenue',          'street',      'Red',       24000, 15000, 12000,    2000,  10000, 30000, 75000,  92500,   110000),
  (25, 'B. & O. Railroad',         'railroad',    'Station',   20000, null,  10000,    null,  null,  null,  null,   null,    null),
  (26, 'Atlantic Avenue',          'street',      'Yellow',    26000, 15000, 13000,    2200,  11000, 33000, 80000,  97500,   115000),
  (27, 'Ventnor Avenue',           'street',      'Yellow',    26000, 15000, 13000,    2200,  11000, 33000, 80000,  97500,   115000),
  (28, 'Water Works',              'utility',     'Utility',   15000, null,  7500,     null,  null,  null,  null,   null,    null),
  (29, 'Marvin Gardens',           'street',      'Yellow',    28000, 15000, 14000,    2400,  12000, 36000, 85000,  102500,  120000),
  (30, 'Go To Jail',               'go_to_jail',  null,        null,  null,  null,     null,  null,  null,  null,   null,    null),
  (31, 'Pacific Avenue',           'street',      'Green',     30000, 20000, 15000,    2600,  13000, 39000, 90000,  110000,  127500),
  (32, 'North Carolina Avenue',    'street',      'Green',     30000, 20000, 15000,    2600,  13000, 39000, 90000,  110000,  127500),
  (33, 'Community Chest',          'card',        null,        null,  null,  null,     null,  null,  null,  null,   null,    null),
  (34, 'Pennsylvania Avenue',      'street',      'Green',     32000, 20000, 16000,    2800,  15000, 45000, 100000, 120000,  140000),
  (35, 'Short Line',               'railroad',    'Station',   20000, null,  10000,    null,  null,  null,  null,   null,    null),
  (36, 'Chance',                   'card',        null,        null,  null,  null,     null,  null,  null,  null,   null,    null),
  (37, 'Park Place',               'street',      'Dark Blue', 35000, 20000, 17500,    3500,  17500, 50000, 110000, 130000,  150000),
  (38, 'Luxury Tax',               'tax',         null,        null,  null,  null,     null,  null,  null,  null,   null,    null),
  (39, 'Boardwalk',                'street',      'Dark Blue', 40000, 20000, 20000,    5000,  20000, 60000, 140000, 170000,  200000)
) as s (
  space_index, name, kind, group_name,
  price, house_cost, mortgage_value,
  rent_base, rent_1, rent_2, rent_3, rent_4, rent_hotel
);

-- The UK set: the same board, with the UK names at the same index. Every number
-- comes from the US row it joins to (§6.7).
insert into public.board_spaces (
  id, board_set, space_index, name, kind, group_name,
  price, house_cost, mortgage_value,
  rent_base, rent_1, rent_2, rent_3, rent_4, rent_hotel
)
select
  'uk:' || lpad(uk.space_index::text, 2, '0'),
  'uk',
  us.space_index,
  uk.name,
  us.kind,
  us.group_name,
  us.price,
  us.house_cost,
  us.mortgage_value,
  us.rent_base,
  us.rent_1,
  us.rent_2,
  us.rent_3,
  us.rent_4,
  us.rent_hotel
from public.board_spaces us
join (values
  ( 0, 'GO'),
  ( 1, 'Old Kent Road'),
  ( 2, 'Community Chest'),
  ( 3, 'Whitechapel Road'),
  ( 4, 'Income Tax'),
  ( 5, 'Kings Cross Station'),
  ( 6, 'The Angel Islington'),
  ( 7, 'Chance'),
  ( 8, 'Euston Road'),
  ( 9, 'Pentonville Road'),
  (10, 'Jail / Just Visiting'),
  (11, 'Pall Mall'),
  (12, 'Electric Company'),
  (13, 'Whitehall'),
  (14, 'Northumberland Avenue'),
  (15, 'Marylebone Station'),
  (16, 'Bow Street'),
  (17, 'Community Chest'),
  (18, 'Marlborough Street'),
  (19, 'Vine Street'),
  (20, 'Free Parking'),
  (21, 'Strand'),
  (22, 'Chance'),
  (23, 'Fleet Street'),
  (24, 'Trafalgar Square'),
  (25, 'Fenchurch St. Station'),
  (26, 'Leicester Square'),
  (27, 'Coventry Street'),
  (28, 'Water Works'),
  (29, 'Piccadilly'),
  (30, 'Go To Jail'),
  (31, 'Regent Street'),
  (32, 'Oxford Street'),
  (33, 'Community Chest'),
  (34, 'Bond Street'),
  (35, 'Liverpool St. Station'),
  (36, 'Chance'),
  (37, 'Park Lane'),
  (38, 'Super Tax'),
  (39, 'Mayfair')
) as uk (space_index, name) on uk.space_index = us.space_index
where us.board_set = 'us';
