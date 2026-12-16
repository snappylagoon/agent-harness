import { expect, test } from "bun:test";

import { FLAGS } from "@agent-harness/app/features/settings/Flags";

// The component tests pin the CodeMirror flag off (tests/app/Dom.ts), so the table is the only place that says what the app does.
test("the app opens the CodeMirror message box by default", () => {
  expect(FLAGS.find((flag) => flag.name === "composerCodemirror")?.fallback).toBe(true);
});
