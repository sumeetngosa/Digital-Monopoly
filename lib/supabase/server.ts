import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";

/**
 * The Supabase client for server components and route handlers. It reads the
 * caller's session from cookies and carries the anon key only, so Row Level
 * Security decides what it may see — the service-role key never appears here.
 */
export async function createClient() {
  const cookieStore = await cookies();

  return createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return cookieStore.getAll();
        },
        setAll(cookiesToSet) {
          try {
            for (const { name, value, options } of cookiesToSet) {
              cookieStore.set(name, value, options);
            }
          } catch {
            // A server component cannot set cookies. The session is refreshed in
            // middleware instead, so this is safe to ignore.
          }
        },
      },
    },
  );
}
