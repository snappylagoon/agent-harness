import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { HARNESS_NAME } from "@agent-harness/core/Identity";
import { UI_SDK_COMPONENTS } from "@agent-harness/ui-sdk/Components";

const UI_DIR = join(import.meta.dir, "..", "..", "apps", `${HARNESS_NAME}-app`, "src", "components", "ui");

/** Every name the component files export, read from their `export { ... }` and `export const|function` lines. */
function exported(): Set<string> {
  const names = new Set<string>();
  for (const file of readdirSync(UI_DIR).filter((name) => name.endsWith(".tsx"))) {
    const text = readFileSync(join(UI_DIR, file), "utf8");
    for (const block of text.matchAll(/export \{([^}]*)\}/g)) {
      for (const part of block[1]!.split(",")) {
        const name = part.trim().split(/\s+as\s+/).pop();
        if (name) names.add(name);
      }
    }
    for (const match of text.matchAll(/^export (?:const|function) (\w+)/gm)) names.add(match[1]!);
  }
  return names;
}

describe("UI_SDK_COMPONENTS", () => {
  test("every name is an export of the app's components/ui", () => {
    const have = exported();
    expect(UI_SDK_COMPONENTS.filter((name) => !have.has(name))).toEqual([]);
  });

  test("no name is listed twice", () => {
    expect(new Set(UI_SDK_COMPONENTS).size).toBe(UI_SDK_COMPONENTS.length);
  });
});
