import { createBrowserClient } from "@supabase/ssr";

/**
 * The Supabase client for the browser. It carries the anon key only: every row
 * it can reach is decided by Row Level Security, keyed to the signed-in banker.
 * The service-role key is never imported here — it would ship in the bundle.
 */
export function createClient() {
  return createBrowserClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
  );
}
