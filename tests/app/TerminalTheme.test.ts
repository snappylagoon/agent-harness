import { describe, expect, test } from "bun:test";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

import { AYU_TOKENS } from "@agent-harness/app/features/terminal/TerminalTheme";

const colors = dirname(Bun.resolveSync("codemirror-theme-ayu", join(import.meta.dir, "../../apps/agent-harness-app")));

describe("the terminal theme", () => {
  test.each(["light", "dark"] as const)("uses the %s tokens of the code block theme", async (mode) => {
    const tokens: { editor: object; syntax: object } = await import(pathToFileURL(join(colors, "colors", `${mode}.js`)).href);
    expect(tokens.editor).toMatchObject(AYU_TOKENS[mode].editor);
    expect(tokens.syntax).toMatchObject(AYU_TOKENS[mode].syntax);
  });
});
