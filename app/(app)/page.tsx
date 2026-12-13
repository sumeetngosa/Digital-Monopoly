import { redirect } from "next/navigation";

/**
 * §2 step 2: signing in lands the banker on **Games**.
 *
 * This is the root of the app, and the middleware sends a banker who signs in
 * back to whatever they asked for — which for a fresh sign-in is this path. So
 * this redirect is what decides where signing in leaves them, and it points at
 * the games list rather than at a copy of it: a second games list here would be
 * a second place for the same screen to drift.
 *
 * It was `/health` until P3T-T06 — a Phase 0 leftover from when the deploy check
 * was the only screen behind the guard. `/health` is still there and still
 * reachable; it is just no longer where signing in leaves anyone.
 */
export default function HomePage() {
  redirect("/games");
}
