import { ClerkProvider } from "@clerk/nextjs";
import type { Metadata } from "next";
import { IBM_Plex_Mono, Inter } from "next/font/google";
import type { ComponentProps, ReactNode } from "react";
import { APP_NAME } from "@/lib/app-config";
import "./globals.css";

// §13 type: Inter for names, labels and headings; IBM Plex Mono with tabular
// figures for every amount.
const inter = Inter({
  variable: "--font-inter",
  subsets: ["latin"],
  display: "swap",
});

const plexMono = IBM_Plex_Mono({
  variable: "--font-plex-mono",
  subsets: ["latin"],
  weight: ["400", "500", "600"],
  display: "swap",
});

/**
 * Clerk's own type for its `appearance` prop, read off the provider rather than
 * restated. The `satisfies` below is the point of the alias: TypeScript only
 * reports an unknown property in a *fresh* object literal, and an object
 * assigned to a plain `const` is no longer fresh by the time it reaches the
 * provider — which is how four `variables` names Clerk had already renamed
 * passed `npm run typecheck` while doing nothing at all on the screen.
 *
 * It settles `variables` and `options`. It does not settle `elements` — see
 * `ClerkElementName` below, which does.
 */
type ClerkAppearance = NonNullable<
  ComponentProps<typeof ClerkProvider>["appearance"]
>;

/**
 * The element names Clerk's version actually has.
 *
 * `satisfies ClerkAppearance` accepts any key in an `elements` object: the type
 * is a union of `Partial<Record<name, string | CSSObject>>`, one member per
 * element, and `CSSObject` is broad enough that TypeScript reports nothing. A
 * misspelled name there is a silent no-op — the same failure that shipped twice.
 *
 * The names are still recoverable from Clerk: inferring the key of each member
 * of that union gives back the list. Rolling it into an object type makes a name
 * Clerk does not have a compile error.
 *
 * If Clerk ever reshapes `Elements` so the inference stops working, this
 * collapses to `never` and every element below fails to compile — loud, in CI,
 * which is the right way round for it to break.
 */
type ElementNameOf<T> = T extends Partial<Record<infer Name, unknown>>
  ? Name
  : never;
type ClerkElementName = ElementNameOf<
  NonNullable<ClerkAppearance["elements"]>
>;

/**
 * The two things `variables` cannot say for us.
 *
 * - Clerk draws a fixed 25rem card; §13's panel is sized by the column it is in,
 *   which is narrower, so the card's content hung past the panel's edge. Both
 *   wrappers are told to take the width they are given.
 * - Clerk derives an input's border from its own neutral colour at 15% opacity.
 *   That is not a §13 token and it is barely visible on the panel, so the unit's
 *   edge goes on instead.
 *
 * **Every control is at least 44 px tall (§13).** Clerk's own defaults are
 * shorter — its primary and social buttons measured 32 px and its inputs 34 px
 * — and §13's tap target is not a preference. The heights are set here rather
 * than on the sign-in page because Clerk draws every one of these controls, and
 * a size that lives on one screen is a size the next Clerk component will not
 * have. The inline actions and footer links are grown the same way, and the logo
 * link gets a 44 px box around an unchanged 14 px logo so the brand is not
 * enlarged to satisfy the rule.
 */
const CLERK_ELEMENTS = {
  rootBox: "w-full",
  cardBox: "w-full",
  formFieldInput: "border border-unit-edge min-h-11",
  formButtonPrimary: "min-h-11",
  formButtonReset: "min-h-11",
  socialButtonsBlockButton: "min-h-11",
  formFieldInputShowPasswordButton: "min-h-11 min-w-11",
  formFieldAction: "inline-flex min-h-11 items-center",
  footerActionLink: "inline-flex min-h-11 items-center",
  identityPreviewEditButton: "min-h-11 min-w-11",
  otpCodeFieldInput: "min-h-11",
  logoBox: "inline-flex min-h-11 items-center",
} satisfies Partial<Record<ClerkElementName, string>>;

/**
 * Clerk's screens, in the unit's colours — set here rather than on the sign-in
 * page, because Clerk draws more than the sign-in form: the banker's button in
 * the header is Clerk's too, and a palette that lives on one screen is a palette
 * the next Clerk component will not have.
 *
 * Three mechanisms, and what each one is for:
 *
 * - **`cssLayerName`** puts Clerk's stylesheet inside a CSS layer. Without it
 *   Clerk injects plain, unlayered rules, and an unlayered rule beats every rule
 *   inside `@layer utilities` — which is where Tailwind v4 puts each class in
 *   `elements` below. This is why the previous attempt's element classes applied
 *   to nothing while its variables worked. `globals.css` declares the order:
 *   Clerk's layer after Tailwind's own, before `utilities`.
 * - **`variables`** reads §13's custom properties, which is what keeps the
 *   palette defined in exactly one place. The names are Clerk v7's: it renamed
 *   `colorText` → `colorForeground`, `colorTextSecondary` → `colorMutedForeground`,
 *   `colorInputBackground` → `colorInput` and `colorInputText` → `colorInputForeground`,
 *   and the old spellings are not in its type — it ignores them without a word.
 * - **`options.elevation: "flush"`** is Clerk's own switch for drawing inside
 *   somebody else's container: it takes the border, the corner radius, the
 *   shadow and the padding off its card, so the unit's `Panel` is the only
 *   surface on the screen. Being an option rather than a class, it cannot be
 *   overridden back by a stylesheet.
 *
 * Every name below was read from the installed `@clerk/react` types, not
 * guessed. Nothing here is a hex value.
 */
const CLERK_APPEARANCE = {
  cssLayerName: "clerk",
  variables: {
    colorPrimary: "var(--lcd-digit)",
    colorPrimaryForeground: "var(--lcd-bg)",
    colorBackground: "var(--unit-panel)",
    colorForeground: "var(--text)",
    colorMutedForeground: "var(--text-dim)",
    colorInput: "var(--unit-body)",
    colorInputForeground: "var(--text)",
    colorDanger: "var(--lcd-alert)",
    colorSuccess: "var(--pay-in)",
    // §13: 4 px on keys. Clerk scales its own radii from this one number — keys
    // to it exactly, the card to twice it — so 4 px is also §13's 8 px panel.
    borderRadius: "4px",
    fontFamily: "var(--font-inter)",
  },
  options: {
    elevation: "flush",
  },
  elements: CLERK_ELEMENTS,
} satisfies ClerkAppearance;

export const metadata: Metadata = {
  title: APP_NAME,
  description: `${APP_NAME} — the banking unit for a game night.`,
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <ClerkProvider appearance={CLERK_APPEARANCE}>
      <html lang="en" className={`${inter.variable} ${plexMono.variable}`}>
        <body className="min-h-dvh antialiased">{children}</body>
      </html>
    </ClerkProvider>
  );
}
