import type { NextConfig } from "next";

// cacheComponents is off deliberately: every signed-in route reads the Clerk
// session, and with it on each one needs a Suspense boundary or
// `instant = false` before it will build. It also drags partialPrefetching with
// it. The spec asks for a plain App Router app.
const nextConfig: NextConfig = {};

export default nextConfig;
