-- The rules that a column constraint cannot express.
--
-- Three of these exist because the rule counts rows or reads another table:
-- a game has at most eight players, a player's starting balance is copied from
-- the game, and the game's currency symbol comes from the board set. The other
-- two keep a column honest without trusting the writer: `updated_at` moves by
-- itself, and a holding's `version` cannot be forgotten.
--
-- The functions that read other rows are `security definer` with an empty
-- `search_path`. They are integrity rules, not permission rules: they must hold
-- for every writer, including the service role and a migration, and they must not
-- depend on the caller being able to see the rows they count. Nothing in them
-- trusts an argument — every name is schema-qualified.

-- `games.updated_at` (§7). Also set by the money RPCs, so the game list's "last
-- played" follows the ledger rather than only the game's own edits.
create function public.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

create trigger games_set_updated_at
  before update on public.games
  for each row
  execute function public.set_updated_at();

-- `games.currency_symbol`: '$' for the US set, '£' for the UK set, derived from
-- the board (§7). The trigger overwrites whatever arrived rather than refusing
-- it, so the symbol can never disagree with the board; the column check in the
-- tables migration is the second gate for a writer that bypasses triggers.
create function public.set_currency_symbol()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.currency_symbol := case new.board_set
    when 'us' then '$'
    when 'uk' then '£'
  end;
  return new;
end;
$$;

create trigger games_set_currency_symbol
  before insert on public.games
  for each row
  execute function public.set_currency_symbol();

-- `players.starting_balance`: "copied from the game on insert" (§7). The route
-- may send one; if it does not, the game's is used, so a player never lands with
-- a null balance and the table needs no default of its own.
create function public.copy_starting_balance()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.starting_balance is null then
    select g.starting_balance into new.starting_balance
    from public.games g
    where g.id = new.game_id;
  end if;
  return new;
end;
$$;

create trigger players_copy_starting_balance
  before insert on public.players
  for each row
  execute function public.copy_starting_balance();

-- A game has at most eight players (§7, §5). A plain check cannot count rows, so
-- it is a trigger — and it takes the game's row lock first, because two inserts
-- that both count seven would otherwise both succeed and leave nine.
create function public.enforce_eight_players()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  player_count integer;
begin
  perform 1 from public.games g where g.id = new.game_id for update;

  select count(*) into player_count
  from public.players p
  where p.game_id = new.game_id;

  if player_count >= 8 then
    -- SQLSTATE P0001; the route maps it to 422 with §6.3's sentence for the
    -- table: "the board has eight tokens".
    raise exception 'the board has eight tokens'
      using errcode = 'P0001';
  end if;

  return new;
end;
$$;

create trigger players_enforce_eight
  before insert on public.players
  for each row
  execute function public.enforce_eight_players();

-- `holdings.version`: "bumped on every change, for optimistic concurrency" (§7,
-- §9 rule 10). A trigger, not a convention, so no writer can forget it and a
-- stale write is always detectable.
create function public.bump_holding_version()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.version := old.version + 1;
  return new;
end;
$$;

create trigger holdings_bump_version
  before update on public.holdings
  for each row
  execute function public.bump_holding_version();
