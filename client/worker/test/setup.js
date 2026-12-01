// Builds the local D1 database from migrations/, the same files `wrangler d1 migrations apply` runs on the live one.
// applyD1Migrations skips files it has already applied, so running this before every test file is cheap.
import { applyD1Migrations, env } from "cloudflare:test";

await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
