// A stand-in for a vendor CLI that needs a login (`codex`): the first argument is a marker file that says "signed in".
// `--version` prints a version the binding accepts; `login status` exits 1 until the marker exists; `login` writes the marker.
// Offline and instant: the probe runs it through a fake spawn that prepends `bun <this file> <marker>`.
import { existsSync, writeFileSync } from "node:fs";

const [marker, ...argv] = process.argv.slice(2);

if (argv.includes("--version")) {
  console.log("codex-cli 0.200.0");
} else if (argv[0] === "login" && argv[1] === "status") {
  process.exit(existsSync(marker!) ? 0 : 1);
} else if (argv[0] === "login") {
  writeFileSync(marker!, "signed in");
}
