import { auth } from "@clerk/nextjs/server";
import { createClient as createSupabaseClient } from "@supabase/supabase-js";

/**
 * The Supabase client for server components and route handlers, carrying the
 * signed-in banker's own Clerk token.
 *
 * **Why the token matters.** §7 and §9 rule 1 build every policy on
 * `auth.jwt()->>'sub'` being the Clerk user id. This is the only thing that puts
 * it there. PostgREST runs the query as the role in the token, so RLS sees the
 * banker; without one it runs as `anon`, which holds no privilege on any table
 * (§9 rule 2) and refuses the request outright. That refusal is the safety
 * property working — a client that has lost the session fails loudly instead of
 * reading somebody's game.
 *
 * The anon key travels alongside because Supabase expects it on every request.
 * The service-role key never appears in this file, or anywhere a request is
 * served: it bypasses RLS, and §11 keeps it for the webhook and migrations
 * (§9 rule 3).
 *
 * Signed out, `getToken()` returns null and the request goes out with no bearer
 * at all — so it is refused rather than quietly served as another role. Route
 * handlers check the session before they get here anyway (§9 rule 17); this is
 * the second gate, not the only one.
 *
 * **One line is conditional.** Supabase accepting this token depends on the
 * project trusting Clerk as a third-party auth provider, which is a dashboard
 * setting (Authentication → Sign In / Providers) and not something in this
 * repository. If the project is instead configured the older way — a Clerk JWT
 * template signed with the Supabase secret — then the one change here is the
 * `getToken()` call below, to `getToken({ template: "<the template's name>" })`.
 */
export async function createClient() {
  const { getToken } = await auth();
  const token = await getToken();

  return createSupabaseClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      global: {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      },
      // Nothing is persisted and nothing is refreshed here: Clerk owns the
      // session, and this client is built per request with whatever token that
      // session has right now.
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
      },
    },
  );
}
