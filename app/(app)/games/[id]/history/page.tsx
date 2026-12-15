import Link from "next/link";
import { Ledger } from "@/components/ledger";
import { RetryButton } from "@/components/retry-button";
import { ScreenHeading } from "@/components/screen-heading";
import { Button } from "@/components/ui/button";
import { Panel } from "@/components/ui/panel";
import { createClient } from "@/lib/supabase/server";
import type { GameRow, PlayerRow, TransactionRow } from "@/lib/types";

/**
 * §2 step 6 and §6.5: the History screen.
 *
 * **This is a server component because the list is the full ledger.** §8's
 * `GET /api/games/[id]` deliberately returns only the last 50 transactions for
 * the table; the history reads every row through the RLS-scoped server client
 * instead, so a game night's whole past is here and that route's shape is left
 * alone.
 *
 * The session is the caller's: `createClient` carries the banker's own Clerk
 * token, so RLS decides which game, players and rows this page can see. The id
 * from the URL is only ever used together with that token (§9 rule 1).
 *
 * The rows go to `components/ledger.tsx` for the filters and the rendering;
 * the running balance and the reversal pairing are `lib/ledger.ts`'s.
 */

type HistoryPageProps = { params: Promise<{ id: string }> };

export default async function HistoryPage({ params }: HistoryPageProps) {
  const { id } = await params;
  const supabase = await createClient();

  const { data: games, error: gameError } = await supabase
    .from("games")
    .select("*")
    .eq("id", id)
    .limit(1)
    .overrideTypes<GameRow[], { merge: false }>();

  const game = games?.[0] ?? null;

  if (gameError !== null || game === null) {
    return (
      <section className="mx-auto flex w-full max-w-2xl flex-col gap-5">
        <ScreenHeading title="History" backHref="/games" backLabel="Back to games" />
        <Panel className="flex flex-col items-start gap-3 p-6">
          <p role="alert" className="text-sm text-lcd-alert">
            That game is not here.
          </p>
        </Panel>
      </section>
    );
  }

  const [playersResult, transactionsResult] = await Promise.all([
    supabase
      .from("players")
      .select("*")
      .eq("game_id", game.id)
      .order("sort_order", { ascending: true })
      .overrideTypes<PlayerRow[], { merge: false }>(),
    // Every movement, newest first — no limit. The screen reads the ledger, not
    // §8's table summary.
    supabase
      .from("transactions")
      .select("*")
      .eq("game_id", game.id)
      .order("created_at", { ascending: false })
      .overrideTypes<TransactionRow[], { merge: false }>(),
  ]);

  if (playersResult.error !== null || transactionsResult.error !== null) {
    return (
      <section className="mx-auto flex w-full max-w-2xl flex-col gap-5">
        <ScreenHeading
          title="History"
          backHref={`/games/${game.id}`}
          backLabel="Back to the table"
        />
        <Panel className="flex flex-col items-start gap-3 p-6">
          <p role="alert" className="text-sm text-lcd-alert">
            The history could not be read. Try again.
          </p>
          <RetryButton />
        </Panel>
      </section>
    );
  }

  return (
    <section className="mx-auto flex w-full max-w-2xl flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <h1 className="truncate font-sans text-xl font-semibold text-text">History</h1>
          <span className="text-xs text-text-dim">
            {game.name} · {game.board_set.toUpperCase()} ({game.currency_symbol})
          </span>
        </div>
        <Button asChild variant="ghost">
          <Link href={`/games/${game.id}`}>Back to the table</Link>
        </Button>
      </div>

      <Ledger
        players={playersResult.data ?? []}
        transactions={transactionsResult.data ?? []}
        currencySymbol={game.currency_symbol}
      />
    </section>
  );
}
