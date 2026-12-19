import { expect, test } from "bun:test";
import { HeaderPosition, headerPosition } from "@agent-harness/app/features/markdown/HeaderPosition";

test.each([
  [20, 200, 32, 0, HeaderPosition.Flow],
  [0, 200, 32, 0, HeaderPosition.Flow],
  [-20, 200, 32, 0, HeaderPosition.Sticky],
  [-20, 32, 32, 0, HeaderPosition.End],
  [-20, 20, 32, 0, HeaderPosition.End],
  [20, 220, 32, 40, HeaderPosition.Sticky],
  [20, 72, 32, 40, HeaderPosition.End],
  [40, 60, 32, 40, HeaderPosition.Flow],
])("header geometry %s/%s/%s/%s -> %s", (top, bottom, height, viewport, expected) => {
  expect(headerPosition(top, bottom, height, viewport)).toBe(expected);
});
