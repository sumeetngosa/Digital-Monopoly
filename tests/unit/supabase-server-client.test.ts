import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * P2T-T05: the bridge from the Clerk session into the Supabase client.
 *
 * What this can prove without a browser is the wiring: the token the session
 * hands over is the bearer the client goes out with, and the service-role key is
 * never the one it is built with. Whether Supabase *accepts* that token depends
 * on the project trusting Clerk, which is a dashboard setting — see the PR.
 */

const mocks = vi.hoisted(() => ({
  getToken: vi.fn(),
  createClient: vi.fn(),
}));

vi.mock("@clerk/nextjs/server", () => ({
  auth: () => Promise.resolve({ getToken: mocks.getToken }),
}));

vi.mock("@supabase/supabase-js", () => ({
  createClient: (...args: unknown[]) => {
    mocks.createClient(...args);
    return { from: vi.fn() };
  },
}));

import { createClient } from "@/lib/supabase/server";

type ClientOptions = {
  global: { headers: Record<string, string> };
  auth: Record<string, boolean>;
};

describe("the server Supabase client", () => {
  beforeEach(() => {
    mocks.getToken.mockReset();
    mocks.createClient.mockReset();
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "the-anon-key";
  });

  it("carries the signed-in banker's Clerk token as the bearer", async () => {
    mocks.getToken.mockResolvedValue("the-clerk-session-token");

    await createClient();

    const [url, key, options] = mocks.createClient.mock.calls[0] as [
      string,
      string,
      ClientOptions,
    ];

    expect(url).toBe("https://example.supabase.co");
    expect(key).toBe("the-anon-key");
    // This header is the whole point: it is what makes `auth.jwt()->>'sub'` the
    // banker's Clerk id, and every policy in §7 reads that.
    expect(options.global.headers.Authorization).toBe("Bearer the-clerk-session-token");
    // Clerk owns the session; this client keeps nothing and refreshes nothing.
    expect(options.auth).toMatchObject({
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    });
  });

  it("sends no bearer when there is no session, so the request is refused rather than served", async () => {
    mocks.getToken.mockResolvedValue(null);

    await createClient();

    const options = mocks.createClient.mock.calls[0]?.[2] as ClientOptions;

    expect(options.global.headers).toEqual({});
  });

  it("is never built with the service-role key", async () => {
    process.env.SUPABASE_SERVICE_ROLE_KEY = "the-service-role-key";

    mocks.getToken.mockResolvedValue("the-clerk-session-token");

    await createClient();

    const key = mocks.createClient.mock.calls[0]?.[1] as string;

    // §9 rule 3: the service-role key bypasses RLS. It must not be what a
    // request is served with, even when it is sitting in the environment.
    expect(key).not.toBe("the-service-role-key");
    expect(key).toBe("the-anon-key");
  });
});
