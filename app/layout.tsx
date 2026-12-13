import { ClerkProvider } from "@clerk/nextjs";
import type { Metadata } from "next";
import { IBM_Plex_Mono, Inter } from "next/font/google";
import type { ReactNode } from "react";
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
 * Clerk's screens, in the unit's colours — set here rather than on the sign-in
 * page, because Clerk draws more than the sign-in form: the banker's button in
 * the header is Clerk's too, and a palette that lives on one screen is a palette
 * the next Clerk component will not have.
 *
 * Two mechanisms, and the reason for both:
 *
 * - **`variables`** reads §13's custom properties, which is what keeps the
 *   palette defined in exactly one place. Clerk resolves some of these and not
 *   others — `colorPrimary` reaches its button, while the text and input colours
 *   do not, which is what the product owner saw as dark text on a dark panel.
 *   Values that Clerk derives rather than uses verbatim do not survive a
 *   `var(...)`, and it falls back to its own light defaults for them.
 * - **`elements`** paints the surfaces §13 is actually about, with the Tailwind
 *   classes those same tokens generate. A class is applied as written, so this
 *   half does not depend on how Clerk derives anything.
 *
 * Every element name below was read from the installed `@clerk/react` types, not
 * guessed: a name Clerk does not know is ignored in silence, which is the same
 * failure this fix is about. Nothing here is a hex value.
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
  elements: {
    // The sign-in page supplies the unit's panel, so Clerk's own card stops
    // being a second one: same place, no surface of its own. Two offset
    // rectangles was the other half of what the product owner saw.
    rootBox: "w-full",
    cardBox: "w-full bg-transparent shadow-none",
    card: "bg-transparent shadow-none border-0",

    headerTitle: "font-sans text-text",
    headerSubtitle: "font-sans text-text-dim",
    formFieldLabel: "font-sans text-text-dim",
    formFieldInput:
      "min-h-11 rounded-key border border-unit-edge bg-unit-body text-text placeholder:text-text-dim",
    formFieldErrorText: "text-lcd-alert",
    formButtonPrimary: "rounded-key bg-lcd-digit text-lcd-bg hover:opacity-90",
    dividerText: "text-text-dim",
    footerActionText: "text-text-dim",
    footerActionLink: "text-lcd-digit",
    alertText: "text-lcd-alert",
    identityPreviewText: "text-text",
    otpCodeFieldInput: "rounded-key border border-unit-edge bg-unit-body text-text",
  },
} as const;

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
