import { createBrowserClient } from "@supabase/ssr";

/**
 * The Supabase client for the browser.
 *
 * **Unused, and not usable as it stands.** Nothing in the app imports it, and
 * nothing should: the rule is that a client component never talks to Supabase
 * directly. It also carries no Clerk token, so a query through it would go out as
 * `anon`, which holds no privilege on any table (§9 rule 2) — every read refused.
 *
 * It is left in place only because deleting it changes §10's tree, which is the
 * lead's call rather than this task's; see P2T-T05's PR. Nothing should be built
 * on it in the meantime. The service-role key is never imported here — it would
 * ship in the bundle (§9 rule 3).
 */
export function createClient() {
  return createBrowserClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
  );
}
