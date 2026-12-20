import { expect, test } from "bun:test";

import { matchesOutside, sourceFiles } from "./SourceScan";


const LAYOUT = "-app/src/features/layout/";

test("the layout code has files, and none mentions localStorage or sessionStorage", () => {
  expect(sourceFiles().some((file) => file.path.includes(LAYOUT))).toBe(true);
  const found = matchesOutside(/\b(?:localStorage|sessionStorage)\b/g, []);
  expect(Object.keys(found).filter((path) => path.includes(LAYOUT))).toEqual([]);
}, 60_000);
