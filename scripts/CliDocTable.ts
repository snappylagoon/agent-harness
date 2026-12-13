// `bun scripts/CliDocTable.ts --write`: regenerates the Commands table of docs/CLI.md from the CLI's command table.
// Without `--write` it prints the table. `tests/cli/Docs.test.ts` fails when the document differs from it.

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { COMMANDS } from "@agent-harness/cli";

import { renderTable, withTable } from "../tests/cli/DocTable";
import { ROOT } from "../tests/guards/SourceScan";

const path = join(ROOT, "docs", "CLI.md");

if (process.argv.includes("--write")) {
  writeFileSync(path, withTable(readFileSync(path, "utf8"), COMMANDS));
  console.log(`wrote the Commands table of docs/CLI.md (${COMMANDS.length} commands)`);
} else {
  console.log(renderTable(COMMANDS));
}
