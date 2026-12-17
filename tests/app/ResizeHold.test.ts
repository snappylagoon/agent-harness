import { afterEach, describe, expect, test } from "bun:test";

import { ResizeHoldState, beginResizeHold, isResizeHolding, resetResizeHoldForTests, resizeHoldState, subscribeResizeHold } from "../../apps/agent-harness-app/src/lib/ResizeHold";

afterEach(resetResizeHoldForTests);

describe("ResizeHold", () => {
  test("begin holds, the end releases, and listeners see each change once", () => {
    const seen: ResizeHoldState[] = [];
    subscribeResizeHold((state) => seen.push(state));
    const end = beginResizeHold();
    expect(isResizeHolding()).toBe(true);
    end();
    expect(resizeHoldState()).toBe(ResizeHoldState.Idle);
    expect(seen).toEqual(["holding", "idle"]);
  });

  test("two overlapping drags hold until both end; a second end() does nothing", () => {
    const first = beginResizeHold();
    const second = beginResizeHold();
    first();
    first();
    expect(isResizeHolding()).toBe(true);
    second();
    expect(isResizeHolding()).toBe(false);
  });
});
