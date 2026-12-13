import { describe, expect, test } from "bun:test";

import { isShown } from "@agent-harness/app/lib/useDismissible";

describe("isShown: a notice is hidden only while it is the text that was dismissed", () => {
  test.each([
    ["nothing to say", null, null, false],
    ["nothing to say after a dismissal", null, "old", false],
    ["a message never dismissed", "Disk is full", null, true],
    ["the dismissed message again", "Disk is full", "Disk is full", false],
    ["a different message after a dismissal", "Disk is still full", "Disk is full", true],
  ])("%s", (_name, message, dismissed, shown) => {
    expect(isShown(message, dismissed)).toBe(shown);
  });
});
