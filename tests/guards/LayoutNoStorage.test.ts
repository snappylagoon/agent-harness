import { expect, test } from "bun:test";

import { matchesOutside, sourceFiles } from "./SourceScan";

// Ratchet D1.6 of docs/specs/DOCK_WORKSPACE_PLAN.md: the layout code reaches storage only through `lib/PluginState.ts` (the seam that moves onto the
// app's central store), never through `localStorage` or `sessionStorage`. No exceptions, and none may be added.

const LAYOUT = "-app/src/features/layout/";

test("the layout code has files, and none mentions localStorage or sessionStorage", () => {
  expect(sourceFiles().some((file) => file.path.includes(LAYOUT))).toBe(true);
  const found = matchesOutside(/\b(?:localStorage|sessionStorage)\b/g, []);
  expect(Object.keys(found).filter((path) => path.includes(LAYOUT))).toEqual([]);
}, 60_000);
