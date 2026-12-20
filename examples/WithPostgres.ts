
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
