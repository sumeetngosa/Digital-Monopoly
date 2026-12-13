import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

/**
 * The integration layer's own config, separate from `vitest.config.ts` on
 * purpose: it runs against a real database, so it is slower and it writes, and
 * `npm run test` must stay fast and free of docker.
 *
 * Run it through `scripts/integration-test.sh`, which stands the database up and
 * sets the environment this suite expects.
 */
export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("../../", import.meta.url)),
    },
  },
  test: {
    environment: "node",
    include: ["tests/integration/**/*.test.ts"],
    // A real database, a real HTTP hop and a real transaction per test.
    testTimeout: 30000,
    hookTimeout: 120000,
    // The suite shares one database and writes to it, so the files run in order
    // rather than in parallel.
    fileParallelism: false,
  },
});
