import { describe, expect, test } from "bun:test";

import { LanguageId } from "@agent-harness/app/features/viewer/Registry";
import { LONG_LINE_LIMIT, hasLongLine, languageLoader } from "@agent-harness/app/features/viewer/ViewerLanguages";

describe("the long-line guard", () => {
  test.each<[string, string, boolean]>([
    ["empty", "", false],
    ["a line at the limit", "a".repeat(LONG_LINE_LIMIT), false],
    ["a line one over the limit", "a".repeat(LONG_LINE_LIMIT + 1), true],
    ["many short lines over the limit in total", "ab\n".repeat(LONG_LINE_LIMIT), false],
    ["a long line after short ones", `x\n${"a".repeat(LONG_LINE_LIMIT + 1)}\ny`, true],
  ])("%s -> %p", (_name, content, expected) => {
    expect(hasLongLine(content)).toBe(expected);
  });
});

describe("the language loaders", () => {
  test.each(Object.values(LanguageId).filter((id) => id !== LanguageId.Plain))("%s loads a language", async (id) => {
    expect((await languageLoader(id)())?.language).toBeDefined();
  });

  test("plain has no language", async () => {
    expect(await languageLoader(LanguageId.Plain)()).toBeNull();
  });
});
