import { UserButton } from "@clerk/nextjs";
import { auth } from "@clerk/nextjs/server";
import { redirect } from "next/navigation";
import type { ReactNode } from "react";
import { APP_NAME } from "@/lib/app-config";

/**
 * The shell for every signed-in screen (§6.1). It checks the session itself as
 * well as `middleware.ts`: the guard belongs where the data is read, and one of
 * the two standing alone is how a screen ends up reachable.
 *
 * Phase 0 keeps the header to the app's name and the banker's Clerk button; the
 * §13 header, the banker's name and the sound toggle arrive with the design
 * system.
 */
export default async function AppLayout({ children }: { children: ReactNode }) {
  const { userId } = await auth();

  if (!userId) {
    redirect("/sign-in");
  }

  return (
    <div className="flex min-h-dvh flex-col bg-unit-body text-text">
      <header className="flex items-center justify-between gap-4 border-b border-unit-edge bg-unit-panel px-4 py-3">
        <span className="font-mono text-sm tracking-[0.2em] text-lcd-digit uppercase">
          {APP_NAME}
        </span>
        <UserButton />
      </header>
      <main className="flex-1 px-4 py-6">{children}</main>
    </div>
  );
}
