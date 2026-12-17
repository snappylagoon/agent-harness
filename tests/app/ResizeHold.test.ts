import { afterEach, describe, expect, test } from "bun:test";

import { ResizeHoldKind, ResizeHoldState, beginResizeHold, isCenterResizing, isResizeHolding, resetResizeHoldForTests, resizeHoldState, subscribeCenterResize, subscribeResizeHold } from "@agent-harness/app/lib/ResizeHold";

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

  test("only a center drag marks the center; its end is announced once, before the hold ends", () => {
    const seen: string[] = [];
    subscribeResizeHold((state) => seen.push(`hold ${state}`));
    subscribeCenterResize((active) => seen.push(`center ${active}`));
    beginResizeHold()();
    expect(seen).toEqual(["hold holding", "hold idle"]);
    seen.length = 0;
    const end = beginResizeHold(ResizeHoldKind.Center);
    expect(isCenterResizing()).toBe(true);
    end();
    end();
    expect(isCenterResizing()).toBe(false);
    expect(seen).toEqual(["hold holding", "center true", "center false", "hold idle"]);
  });
});
