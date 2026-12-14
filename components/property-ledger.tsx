import Link from "next/link";
import type { BoardSpaceRow, HoldingWithSpace } from "@/lib/types";
import { formatMoney } from "@/lib/money";
import { groupColourClass } from "@/components/group-colour";
import { Panel } from "@/components/ui/panel";
import { cn } from "@/lib/utils";

type PropertyLedgerProps = {
  /** The game the ledger belongs to: every space links to its screen on this game (§2 step 6). */
  gameId: string;
  /** All 40 spaces of this game's set, in board order. */
  spaces: BoardSpaceRow[];
  /** One row per ownable space (§7), joined to its space. */
  holdings: HoldingWithSpace[];
  /** Player id to display name, for the owner of each space. */
  playerNames: Record<string, string>;
  /** The game's currency symbol, read from the game row (§7). */
  currencySymbol: string;
};

/**
 * §6.7's property ledger: every space of the board grouped by colour, showing
 * the owner, the houses, the mortgage state and the price.
 *
 * §13's rule is kept in the markup, not just in the intention. Each group is
 * **named in text**, and each space carries the group's colour as a left edge
 * beside that name — so a banker who cannot separate brown from dark blue can
 * still read which group a space is in.
 *
 * Prices and balances are rendered as they arrive: `formatMoney` and nothing
 * else formats money, and this component computes no amount of its own.
 */
export function PropertyLedger({
  gameId,
  spaces,
  holdings,
  playerNames,
  currencySymbol,
}: PropertyLedgerProps) {
  const bySpaceId = new Map(holdings.map((holding) => [holding.space_id, holding]));

  // Board order, with each group's spaces together. A space with no group — GO,
  // the corners, the cards and the taxes — is not a colour group at all, so it
  // is collected separately rather than given a colour it does not have.
  const groups: { name: string; spaces: BoardSpaceRow[] }[] = [];
  const ungrouped: BoardSpaceRow[] = [];

  for (const space of [...spaces].sort((a, b) => a.space_index - b.space_index)) {
    if (space.group_name === null) {
      ungrouped.push(space);
      continue;
    }

    const group = groups.find((candidate) => candidate.name === space.group_name);
    if (group) group.spaces.push(space);
    else groups.push({ name: space.group_name, spaces: [space] });
  }

  return (
    <div className="flex flex-col gap-4">
      {groups.map((group) => (
        <Panel key={group.name} className="flex flex-col gap-2 p-4">
          <h3 className="flex items-center gap-2 font-sans text-sm font-medium text-text">
            <Edge className={groupColourClass(group.name)} />
            {group.name}
          </h3>
          <ul className="flex flex-col divide-y divide-unit-edge">
            {group.spaces.map((space) => (
              <SpaceRow
                key={space.id}
                gameId={gameId}
                space={space}
                holding={bySpaceId.get(space.id)}
                playerNames={playerNames}
                currencySymbol={currencySymbol}
                edge={groupColourClass(group.name)}
              />
            ))}
          </ul>
        </Panel>
      ))}

      {ungrouped.length > 0 ? (
        <Panel className="flex flex-col gap-2 p-4">
          <h3 className="flex items-center gap-2 font-sans text-sm font-medium text-text">
            <Edge className={null} />
            The rest of the board
          </h3>
          <ul className="flex flex-col divide-y divide-unit-edge">
            {ungrouped.map((space) => (
              <SpaceRow
                key={space.id}
                gameId={gameId}
                space={space}
                holding={bySpaceId.get(space.id)}
                playerNames={playerNames}
                currencySymbol={currencySymbol}
                edge={null}
              />
            ))}
          </ul>
        </Panel>
      ) : null}
    </div>
  );
}

/**
 * The group's colour as §13 asks for it: a left edge. A group §13 has no colour
 * for keeps the space and loses the colour, so the rows stay aligned.
 */
function Edge({ className }: { className: string | null }) {
  return (
    <span
      aria-hidden="true"
      className={cn("h-4 w-1 shrink-0 rounded-key", className ?? "bg-transparent")}
    />
  );
}

/**
 * One space, and the way into its detail: the row is a link to the ledger
 * screen with that space named in the query (§2 step 6, §6.7). The table's own
 * copy of the ledger is read-only in every other respect — this link navigates,
 * it moves no money.
 *
 * A mortgaged space says "Mortgaged" and a house count says how many, because
 * §13 forbids carrying either meaning in colour alone.
 */
function SpaceRow({
  gameId,
  space,
  holding,
  playerNames,
  currencySymbol,
  edge,
}: {
  gameId: string;
  space: BoardSpaceRow;
  holding?: HoldingWithSpace;
  playerNames: Record<string, string>;
  currencySymbol: string;
  edge: string | null;
}) {
  const ownerId = holding?.owner_player_id ?? null;
  const owner = ownerId === null ? "Unowned" : (playerNames[ownerId] ?? "Unowned");
  const houses = holding?.houses ?? 0;

  return (
    <li>
      <Link
        href={`/games/${gameId}/ledger?space=${space.id}`}
        className="group flex min-h-11 flex-wrap items-center justify-between gap-2 rounded-key py-2 outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-lcd-digit"
      >
        <div className="flex min-w-0 items-center gap-2">
          <Edge className={edge} />
          <span className="truncate font-sans text-sm text-text group-hover:underline">
            {space.name}
          </span>
          {space.price !== null ? (
            <span className="shrink-0 font-mono text-xs tabular-nums text-text-dim">
              {formatMoney(space.price, currencySymbol)}
            </span>
          ) : null}
        </div>

        <div className="flex shrink-0 items-center gap-3 text-xs">
          <span className={cn("text-text-dim", ownerId !== null && "text-text")}>{owner}</span>
          {houses > 0 ? (
            <span className="text-text-dim">
              {houses === 5 ? "Hotel" : houses === 1 ? "1 house" : `${houses} houses`}
            </span>
          ) : null}
          {holding?.mortgaged ? <span className="text-lcd-alert">Mortgaged</span> : null}
        </div>
      </Link>
    </li>
  );
}
