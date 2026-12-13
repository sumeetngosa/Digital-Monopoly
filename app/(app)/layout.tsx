import { UserButton } from "@clerk/nextjs";
import { auth } from "@clerk/nextjs/server";
import { redirect } from "next/navigation";
import type { ReactNode } from "react";
import { SoundToggle } from "@/components/sound-toggle";
import { APP_NAME } from "@/lib/app-config";

/**
 * The shell for every signed-in screen (§6.1, §13). It checks the session itself
 * as well as `middleware.ts`: the guard belongs where the data is read, and one
 * of the two standing alone is how a screen ends up reachable. That guard is not
 * weakened by anything in this file.
 *
 * The header is §13's: the unit's nameplate on the left, the banker's controls
 * on the right. The name comes from `APP_NAME` and the header carries no `h1` —
 * each screen owns its own, so a page has exactly one.
 */
export default async function AppLayout({ children }: { children: ReactNode }) {
  const { userId } = await auth();

  if (!userId) {
    redirect("/sign-in");
  }

  return (
    <div className="flex min-h-dvh flex-col bg-unit-body text-text">
      <header className="flex min-h-16 items-center justify-between gap-3 border-b border-unit-edge bg-unit-panel px-4 py-2">
        <span className="font-sans text-base font-semibold tracking-wide text-text">
          {APP_NAME}
        </span>
        <div className="flex items-center gap-1">
          <SoundToggle />
          {/* Clerk's avatar defaults to 36 px, under §13's 44 px tap target. */}
          <UserButton appearance={{ elements: { avatarBox: "size-11" } }} />
        </div>
      </header>
      <main className="flex-1 px-4 py-6">{children}</main>
    </div>
  );
}
