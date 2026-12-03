// Builds the local D1 database from migrations/, the same files `wrangler d1 migrations apply` runs on the live one.
// The Workers integration only isolates storage per test file, so reset() empties the database before every test and
// the migrations are applied again: each test starts from the migrated, empty database, whatever the test before it wrote.
import { applyD1Migrations, env, reset } from "cloudflare:test";
import { beforeEach } from "vitest";

beforeEach(async () => {
    await reset();
    await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
});
