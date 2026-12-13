import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { AI_SCOPES, KINDS } from "@agent-harness/core";

// docs/AI_API.md lists every row of the kinds table: its id, its paths and whether it is implemented or reserved.

const page = readFileSync(join(import.meta.dir, "..", "..", "docs", "AI_API.md"), "utf8");
const lines = page.split("\n");

describe("docs/AI_API.md", () => {
  test.each(KINDS.map((row) => [row.id, row] as const))("the row of %s matches the kinds table", (id, row) => {
    const line = lines.find((candidate) => candidate.startsWith(`| \`${id}\` |`));
    expect(line).toBeDefined();
    for (const path of row.paths) {
      expect(line).toContain(`\`/api/v1/ai/${path}\``);
    }
    expect(line).toContain(row.implemented ? "| implemented |" : "| reserved |");
  });

  test.each([...new Set(KINDS.map((row) => row.category)), ...AI_SCOPES])("the page names %s", (name) => {
    expect(page).toContain(name);
  });
});
