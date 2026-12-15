import { Panel } from "@/components/ui/panel";

/**
 * P6P-T02: the History screen is the one server component among the app's
 * screens, so it needs its own loading boundary — without this, a slow read
 * holds the previous screen with no indication that anything is happening.
 *
 * The copy matches the other screens' loading panels; the shape is deliberately
 * the same panel the finished list uses, so the page does not jump.
 */
export default function HistoryLoading() {
  return (
    <section className="mx-auto flex w-full max-w-2xl flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <h1 className="font-sans text-xl font-semibold text-text">History</h1>
          <span className="text-xs text-text-dim">Reading the ledger…</span>
        </div>
      </div>
      <Panel className="p-6 text-sm text-text-dim">Loading the history…</Panel>
    </section>
  );
}
