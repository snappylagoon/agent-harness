import { existsSync, writeFileSync } from "node:fs";

const [marker, ...argv] = process.argv.slice(2);

if (argv.includes("--version")) {
  console.log("codex-cli 0.200.0");
} else if (argv[0] === "login" && argv[1] === "status") {
  process.exit(existsSync(marker!) ? 0 : 1);
} else if (argv[0] === "login") {
  writeFileSync(marker!, "signed in");
}
