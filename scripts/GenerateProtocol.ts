// `bun run protocol:generate`: regenerate the checked-in documents of packages/protocol from its catalogue.
//
//   packages/protocol/generated/openapi.json    the OpenAPI 3.1 document of the REST routes
//   packages/protocol/generated/ws.schema.json  the JSON Schema bundle of the WebSocket messages and the feed events
//
// `bun scripts/GenerateProtocol.ts --check` writes nothing and exits non-zero when a file is out of date.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { toJsonSchemaBundle, toOpenApi } from "@agent-harness/protocol";

const FOLDER = join(import.meta.dir, "..", "packages", "protocol", "generated");

const FILES: readonly (readonly [name: string, make: () => unknown])[] = [
  ["openapi.json", toOpenApi],
  ["ws.schema.json", toJsonSchemaBundle],
];

const check = process.argv.includes("--check");
let stale = 0;
mkdirSync(FOLDER, { recursive: true });
for (const [name, make] of FILES) {
  const text = `${JSON.stringify(make(), null, 2)}\n`;
  const path = join(FOLDER, name);
  if (check) {
    let current = "";
    try {
      current = readFileSync(path, "utf8");
    } catch {
      current = "";
    }
    if (current.replaceAll("\r\n", "\n") !== text) {
      console.error(`STALE: ${name} is out of date: run bun run protocol:generate`);
      stale += 1;
    }
  } else {
    writeFileSync(path, text);
    console.log(`wrote ${name} (${text.length} bytes)`);
  }
}
process.exit(stale === 0 ? 0 : 1);
