/**
 * Run a command against a real PostgreSQL that lives only as long as the command:
 *
 *     bun examples/WithPostgres.ts bun test tests/sessions
 *
 * It starts the `embedded-postgres` server of the storage tests (tests/bdd/storage/postgres.ts, or the one `STORAGE_PG_URL`
 * names), makes a database for the run, sets `STORAGE_URL` for the command, and stops the
 * server when the command ends. The kept unit tests (tests/db/support.ts) and the scenarios then run on PostgreSQL.
 */

import { provision, shutdown } from "../tests/bdd/storage/postgres";

const command = process.argv.slice(2);
if (command.length === 0) {
  console.error("usage: bun examples/WithPostgres.ts <command> [args...]");
  process.exit(2);
}

const made = await provision();
let code = 1;
try {
  const child = Bun.spawn(command, {
    stdio: ["inherit", "inherit", "inherit"],
    env: { ...process.env, STORAGE_URL: made.url },
  });
  code = await child.exited;
} finally {
  await made.stop?.().catch(() => {});
  await shutdown();
}
process.exit(code);
