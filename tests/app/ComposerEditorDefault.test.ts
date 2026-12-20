import { expect, test } from "bun:test";

import { FLAGS } from "@agent-harness/app/features/settings/Flags";

test("the app opens the CodeMirror message box by default", () => {
  expect(FLAGS.find((flag) => flag.name === "composerCodemirror")?.fallback).toBe(true);
});
