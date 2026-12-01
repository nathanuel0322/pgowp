import path from "node:path";
import { defineWorkersProject, readD1Migrations } from "@cloudflare/vitest-pool-workers/config";

// Runs worker/test/*.test.js inside workerd through Miniflare. Everything is set here rather than read from
// wrangler.dev.toml, so the tests never pick up .dev.vars or anything that names the live database:
// - DB is a fresh local D1 database with every file in migrations/ applied (worker/test/setup.js).
// - The secrets are obvious fakes. Stripe, Resend and Turnstile are answered by a fake fetch (worker/test/helpers.js),
//   which throws if a test tries to reach any other host.
export default defineWorkersProject(async () => {
    const migrations = await readD1Migrations(path.join(__dirname, "migrations"));
    return {
        test: {
            name: "worker",
            include: ["worker/**/*.test.js"],
            setupFiles: ["./worker/test/setup.js"],
            poolOptions: {
                workers: {
                    // Each test starts from the migrated, empty database, whatever the test before it wrote.
                    isolatedStorage: true,
                    singleWorker: true,
                    miniflare: {
                        compatibilityDate: "2024-11-01",
                        compatibilityFlags: ["nodejs_compat"],
                        d1Databases: ["DB"],
                        bindings: {
                            TEST_MIGRATIONS: migrations,
                            STRIPE_SECRET_KEY: "sk_test_fake_for_vitest",
                            STRIPE_WEBHOOK_SECRET: "whsec_fake_for_vitest",
                            TURNSTILE_SECRET: "turnstile_fake_for_vitest",
                            RESEND_KEY: "re_fake_for_vitest",
                            BOOKING_SECRET: "booking_secret_fake_for_vitest",
                            ADMIN_PASSWORD: "owner-password-for-tests",
                        },
                    },
                },
            },
        },
    };
});
