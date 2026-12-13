import { readdirSync, rmSync } from "node:fs";
import { join } from "node:path";

import { WORK_PREFIX } from "./WorkDirs";

// `bun run clean:work`: deletes the `.work-*` scratch folders that interrupted scenarios left under tests/ (nothing outside tests/).
const TESTS = join(import.meta.dir, "..");

function sweep(dir: string): number {
  let removed = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name === "node_modules") {
      continue;
    }
    const path = join(dir, entry.name);
    if (entry.name.startsWith(WORK_PREFIX)) {
      rmSync(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      removed += 1;
    } else {
      removed += sweep(path);
    }
  }
  return removed;
}

console.log(`removed ${sweep(TESTS)} .work-* folder(s) under tests/`);
