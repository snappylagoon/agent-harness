import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

import { MIRROR_PATH, renderUiMirror } from "../../scripts/GenerateUiMirror";

// The app's slot mirror is generated from the protocol tables: a stale file fails here (fix: `bun run gen:ui-mirror`).
test("the committed app mirror is what the protocol renders", () => {
  expect(readFileSync(MIRROR_PATH, "utf8")).toBe(renderUiMirror());
});
