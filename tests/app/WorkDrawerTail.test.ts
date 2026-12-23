import { describe, expect, test } from "bun:test";

import { DRAWER_TAIL_MAX, drawerTail } from "@agent-harness/app/features/chat/WorkDrawerSticky";

describe("the room a work drawer leaves under it", () => {
  test.each([
    ["nothing after it", [400], 0],
    ["the footer row", [400, 444], 44],
    ["a long answer is capped", [2000], DRAWER_TAIL_MAX],
    ["hidden children", [0, 0], 0],
  ] as const)("%s", (_name, bottoms, tail) => {
    expect(drawerTail(400, bottoms)).toBe(tail);
  });
});
