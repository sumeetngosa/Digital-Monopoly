import { clerkMiddleware } from "@clerk/nextjs/server";

/**
 * §6.1: signed out, every route lands on the sign-in screen. The sign-in screen
 * is the only route that does not need a session.
 *
 * A plain pathname check rather than Clerk's `createRouteMatcher`, which v7
 * deprecates in favour of checking the session where the data is read —
 * `app/(app)/layout.tsx` does that as well, so neither guard stands alone.
 */
const SIGN_IN_PATH = "/sign-in";

export function isSignInRoute(pathname: string): boolean {
  return pathname === SIGN_IN_PATH || pathname.startsWith(`${SIGN_IN_PATH}/`);
}

export default clerkMiddleware(async (auth, req) => {
  if (isSignInRoute(req.nextUrl.pathname)) {
    return;
  }

  // `redirect_url` brings the banker back to the page they asked for.
  const signInUrl = new URL(SIGN_IN_PATH, req.url);
  signInUrl.searchParams.set(
    "redirect_url",
    `${req.nextUrl.pathname}${req.nextUrl.search}`,
  );

  await auth.protect({ unauthenticatedUrl: signInUrl.toString() });
});

export const config = {
  matcher: [
    // Everything except Next.js internals and static files, unless they are
    // asked for in a search param.
    "/((?!_next|[^?]*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest)).*)",
    // Always run for API routes, which §8 adds later.
    "/(api|trpc)(.*)",
  ],
};
