import { defineConfig } from "vitest/config";

// Two test projects, run together by `npx vitest run`:
// - lib: the shared pricing, catalog and invite logic in src/lib, in plain Node.
// - worker: the /api routes in worker/ and public/_worker.js, inside workerd (the Cloudflare Workers runtime) with a
//   local D1 database. See vitest.worker.config.ts.
export default defineConfig({
    test: {
        projects: [
            { test: { name: "lib", include: ["src/**/*.test.ts"], environment: "node" } },
            "./vitest.worker.config.ts",
        ],
    },
});
