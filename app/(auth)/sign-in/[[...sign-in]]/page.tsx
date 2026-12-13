import { SignIn } from "@clerk/nextjs";
import { Panel } from "@/components/ui/panel";
import { APP_NAME } from "@/lib/app-config";

/**
 * The only signed-out route (§6.1). Everything else redirects here, and the
 * screen is the §13 look rather than Clerk's default.
 *
 * **One card.** The unit's `Panel` is the surface, and Clerk's own card is
 * flattened into it rather than restyled by hand: `options.elevation: "flush"`
 * on the provider in `app/layout.tsx` is Clerk's switch for drawing inside
 * somebody else's container — it takes the card's border, corner, shadow and
 * padding off — and `cardBox: "w-full"` keeps the 25rem card inside the panel
 * instead of hanging off the panel's right edge. The panel is not removed: the
 * unit's surface is the one that stays, because it is the app's.
 *
 * The name and the panel share a column, so the panel lines up under the name
 * rather than floating on an axis of its own.
 *
 * Clerk's colours are set once, on `ClerkProvider`, for every Clerk component
 * rather than for this screen alone.
 */
export default function SignInPage() {
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center bg-unit-body px-4 py-10">
      <div className="flex w-full max-w-sm flex-col gap-6">
        <h1 className="font-sans text-2xl font-semibold tracking-wide text-text">
          {APP_NAME}
        </h1>
        <Panel className="w-full p-6">
          <SignIn />
        </Panel>
      </div>
    </main>
  );
}
