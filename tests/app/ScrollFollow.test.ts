import { describe, expect, test } from "bun:test";

import { FollowEventType, FollowKind, followingOf, reduceFollow } from "@agent-harness/app/features/chat/ScrollFollow";
import type { FollowEvent, FollowState } from "@agent-harness/app/features/chat/ScrollFollow";

// The transcript's follow machine (docs/APP.md, "Transcript scrolling"): Following pins the view to the end while a reply streams, Escaped leaves it where the person is.
// A scroll up escapes at once, even by a few pixels near the end, and growing content never re-pins an escaped view.

const F: FollowState = { kind: FollowKind.Following };
const E: FollowState = { kind: FollowKind.Escaped };
const J: FollowState = { kind: FollowKind.ScrollingToEnd };
const wheel = (deltaY: number, scrollable = true): FollowEvent => ({ type: FollowEventType.Wheel, deltaY, scrollable });
const key = (name: string, scrollable = true): FollowEvent => ({ type: FollowEventType.Key, key: name, scrollable });
const scrolled = (previousTop: number, top: number, distance: number): FollowEvent => ({ type: FollowEventType.Scrolled, previousTop, top, distance });
const grew: FollowEvent = { type: FollowEventType.ContentGrew };
const programmatic: FollowEvent = { type: FollowEventType.ProgrammaticScroll };
const opened: FollowEvent = { type: FollowEventType.WorkOpened };
const jumped: FollowEvent = { type: FollowEventType.JumpedAway };
const pressed: FollowEvent = { type: FollowEventType.ScrollToEndPressed };
const settled: FollowEvent = { type: FollowEventType.ScrollToEndSettled };

const run = (start: FollowState, events: readonly FollowEvent[]): FollowState => events.reduce(reduceFollow, start);

describe("follow transitions", () => {
  const rows: readonly (readonly [string, FollowState, FollowEvent, FollowState])[] = [
    ["wheel up escapes", F, wheel(-3), E],
    ["wheel down keeps following", F, wheel(40), F],
    ["wheel up with nothing to scroll is ignored", F, wheel(-3, false), F],
    ["wheel down keeps escaped", E, wheel(40), E],
    ["arrow up escapes", F, key("ArrowUp"), E],
    ["page up escapes", F, key("PageUp"), E],
    ["home escapes", F, key("Home"), E],
    ["arrow down is not an escape", F, key("ArrowDown"), F],
    ["arrow up with nothing to scroll is ignored", F, key("ArrowUp", false), F],
    ["scrollbar drag up (top fell, far from the end) escapes", F, scrolled(900, 700, 200), E],
    ["a 3px scroll up inside the edge threshold escapes (trackpad)", F, scrolled(1000, 997, 3), E],
    ["a clamp when content shrinks (at the end) is not an escape", F, scrolled(1000, 960, 0), F],
    ["a pin while content grows (top rose) stays following", F, scrolled(900, 950, 120), F],
    ["scrolling down to the end returns", E, scrolled(900, 1000, 0), F],
    ["scrolling down within the threshold returns", E, scrolled(990, 995, 5), F],
    ["still going up near the end stays escaped", E, scrolled(1000, 997, 3), E],
    ["scrolling down but far from the end stays escaped", E, scrolled(100, 200, 800), E],
    ["content growing leaves following", F, grew, F],
    ["content growing leaves escaped", E, grew, E],
    ["a programmatic scroll leaves following", F, programmatic, F],
    ["a programmatic scroll leaves escaped", E, programmatic, E],
    ["a Worked for row opened by hand releases the pin", F, opened, E],
    ["a Worked for row opened while escaped stays escaped", E, opened, E],
    ["a jump from the message rail releases the pin", F, jumped, E],
    ["a jump while escaped stays escaped", E, jumped, E],
    ["the scroll-to-end control starts a smooth jump", E, pressed, J],
    ["the scroll-to-end control while following", F, pressed, J],
    ["a repeated press stays in the jump phase", J, pressed, J],
    ["arriving near the bottom waits for scrollend", J, scrolled(700, 799, 1), J],
    ["layout changes during loading do not cancel the jump", J, scrolled(700, 680, 120), J],
    ["content growth during the jump leaves pinning off", J, grew, J],
    ["a settled jump restores following", J, settled, F],
    ["stale completion cannot undo cancellation", E, settled, E],
    ["completion while already following is harmless", F, settled, F],
    ["wheel down cancels an active jump", J, wheel(40), E],
    ["wheel up cancels an active jump", J, wheel(-40), E],
    ["a navigation key cancels an active jump", J, key("PageDown"), E],
    ["a pointer or another jump cancels the active jump", J, jumped, E],
  ];
  test.each(rows)("%s", (_name, from, event, to) => {
    expect(reduceFollow(from, event)).toEqual(to);
  });
});

describe("sequences", () => {
  test("content grows while pinned, the person scrolls up a little: escaped, and growth does not pull back", () => {
    const end = run(F, [grew, programmatic, scrolled(1000, 1040, 0), wheel(-3), scrolled(1040, 1037, 3), grew, grew, scrolled(1037, 1037, 90)]);
    expect(end).toEqual(E);
  });

  test("slow trackpad scroll up in 2px steps while streaming ends escaped (it used to re-pin inside the 8px edge)", () => {
    const steps = [2, 2, 2, 2, 2].flatMap((_, i) => [scrolled(1000 - 2 * i, 998 - 2 * i, 2 + 2 * i), grew]);
    expect(run(F, steps)).toEqual(E);
  });

  test("escaped, then back to the end, follows again; the stale scroll event of an animation in flight does not undo a new escape", () => {
    const back = run(E, [grew, scrolled(500, 1000, 0)]);
    expect(back).toEqual(F);
    expect(run(back, [wheel(-100), scrolled(1000, 900, 100), scrolled(900, 905, 95)])).toEqual(E);
  });

  test("the control waits through growth and restores following only after settling", () => {
    expect(run(E, [pressed, grew, scrolled(300, 400, 500)])).toEqual(J);
    expect(run(J, [scrolled(400, 900, 0), settled, grew])).toEqual(F);
  });
});

test("only following pins", () => {
  expect([followingOf(F), followingOf(E), followingOf(J)]).toEqual([true, false, false]);
});
