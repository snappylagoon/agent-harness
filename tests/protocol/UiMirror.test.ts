import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

import { MIRROR_PATH, renderUiMirror } from "../../scripts/GenerateUiMirror";

test("the committed app mirror is what the protocol renders", () => {
  expect(readFileSync(MIRROR_PATH, "utf8")).toBe(renderUiMirror());
});
