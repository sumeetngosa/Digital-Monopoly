import { SignIn } from "@clerk/nextjs";
import { Panel } from "@/components/ui/panel";
import { APP_NAME } from "@/lib/app-config";

/**
 * Clerk's form, in the unit's colours.
 *
 * Clerk ships a white card, which on this unit would be the one surface on the
 * screen that is not the app. The values are §13's custom properties rather than
 * their hex values, so the palette still has exactly one definition and Clerk
 * cannot drift from it.
 */
const CLERK_APPEARANCE = {
  variables: {
    colorPrimary: "var(--lcd-digit)",
    colorBackground: "var(--unit-panel)",
    colorText: "var(--text)",
    colorTextSecondary: "var(--text-dim)",
    colorInputBackground: "var(--unit-body)",
    colorInputText: "var(--text)",
    colorDanger: "var(--lcd-alert)",
    colorSuccess: "var(--pay-in)",
    // §13: 4 px on keys. Clerk's own radius is rounder than anything here.
    borderRadius: "4px",
    fontFamily: "var(--font-inter)",
  },
} as const;

/**
 * The only signed-out route (§6.1). Everything else redirects here, and the
 * screen is the §13 look rather than Clerk's default.
 */
export default function SignInPage() {
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-6 bg-unit-body px-4 py-10">
      <h1 className="font-sans text-2xl font-semibold tracking-wide text-text">
        {APP_NAME}
      </h1>
      <Panel className="w-full max-w-sm p-6">
        <SignIn appearance={CLERK_APPEARANCE} />
      </Panel>
    </main>
  );
}
