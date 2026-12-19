import { describe, expect, test } from "bun:test";

import { FollowEventType, FollowKind, followingOf, reduceFollow } from "@agent-harness/app/features/chat/ScrollFollow";
import type { FollowEvent, FollowState } from "@agent-harness/app/features/chat/ScrollFollow";
import { sendScrollOf } from "@agent-harness/app/features/chat/SendScroll";
import type { FollowState } from "@agent-harness/app/features/chat/ScrollFollow";

// The transcript's follow machine (docs/APP.md, "Transcript scrolling"): Following pins the view to the end while a reply streams, Escaped leaves it where the person is,
// ScrollingToEnd waits for the bottom jump, RevealRequired waits for the reveal of a message just sent. A scroll up escapes at once, even by a few pixels near the
// end; growing content never re-pins an escaped view; only a move toward the end resumes following.

const F: FollowState = { kind: FollowKind.Following };
const E: FollowState = { kind: FollowKind.Escaped };
const J: FollowState = { kind: FollowKind.ScrollingToEnd };
const R: FollowState = { kind: FollowKind.RevealRequired };
const wheel = (deltaY: number, scrollable = true): FollowEvent => ({ type: FollowEventType.Wheel, deltaY, scrollable });
const key = (name: string, scrollable = true): FollowEvent => ({ type: FollowEventType.Key, key: name, scrollable });
const scrolled = (previousTop: number, top: number, distance: number): FollowEvent => ({ type: FollowEventType.Scrolled, previousTop, top, distance });
const grew: FollowEvent = { type: FollowEventType.ContentGrew };
const programmatic: FollowEvent = { type: FollowEventType.ProgrammaticScroll };
const opened: FollowEvent = { type: FollowEventType.WorkOpened };
const jumped: FollowEvent = { type: FollowEventType.JumpedAway };
const pressed: FollowEvent = { type: FollowEventType.ScrollToEndPressed };
const settled: FollowEvent = { type: FollowEventType.ScrollToEndSettled };
const reveal: FollowEvent = { type: FollowEventType.RevealRequired };
const revealed: FollowEvent = { type: FollowEventType.Revealed };

const run = (start: FollowState, events: readonly FollowEvent[]): FollowState => events.reduce(reduceFollow, start);

describe("follow transitions", () => {
  const rows: readonly (readonly [string, FollowState, FollowEvent, FollowState])[] = [
    // (the cases are computed from the machine, not baked literals: a stale copy of this table can not pass against a changed machine)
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
    // a fall with room below is the person's at any distance (scrollbar drag, trackpad, inside the 8px edge); a clamp that keeps the top is not a fall
    ["a 4px scroll up inside the edge escapes (scrollbar drag)", F, scrolled(1000, 996, 4), E],
    ["a scroll that keeps the top while content shrinks is not an escape", F, scrolled(1000, 1000, 0), F],
    ["a pin while content grows (top rose) stays following", F, scrolled(900, 950, 120), F],
    ["following stays when growth puts it away from the edge (no movement, not the person)", F, scrolled(900, 900, 300), F],
    ["following: a pin at the end stays", F, scrolled(900, 1000, 0), F],
    ["a pointer or another jump restarts a jump from the jump phase", J, jumped, J],
    ["scrolling down to the end returns", E, scrolled(900, 1000, 0), F],
    ["scrolling down within the threshold returns", E, scrolled(990, 995, 5), F],
    ["scrolling down to the end edge returns", E, scrolled(982, 992, 8), F],
    ["scrolling down past the edge does not return yet", E, scrolled(982, 992, 9), E],
    ["scrolling down by 1px is rounding, not a resume", E, scrolled(982, 983, 8), E],
    ["still going up near the end stays escaped", E, scrolled(1000, 997, 3), E],
    ["a scroll away (top fell, far from the end) stays escaped", E, scrolled(100, 50, 950), E],
    ["a scroll that does not move (growth above the escaped view) never resumes", E, scrolled(900, 900, 0), E],
    ["a 1px rise (rounding) does not resume", E, scrolled(900, 901, 4), E],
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
    ["the scroll-to-end control during a reveal replaces the reveal", R, pressed, J],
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
    ["a jump in flight is cancelled by a new message to reveal; the late scrollend does nothing", J, reveal, R],
    ["a send asks for a reveal from following", F, reveal, R],
    ["a send asks for a reveal from escaped", E, reveal, R],
    ["a send asks for a reveal during a reveal", R, reveal, R],
    ["a wheel up cancels the pending reveal", R, wheel(-40), E],
    ["a wheel down keeps the pending reveal", R, wheel(40), R],
    ["a wheel with nothing to scroll keeps the pending reveal", R, wheel(-40, false), R],
    ["an up key cancels the pending reveal", R, key("PageUp"), E],
    ["a down key keeps the pending reveal", R, key("PageDown"), R],
    ["a jump or a press away cancels the pending reveal", R, jumped, E],
    ["opening a Worked for row cancels the pending reveal", R, opened, E],
    ["the reveal's own scroll does not end it", R, scrolled(100, 700, 300), R],
    ["growth during a reveal keeps it", R, grew, R],
    ["a programmatic pin during a reveal keeps it", R, programmatic, R],
    ["the reveal done returns to following", R, revealed, F],
    ["the jump completion during a reveal is stale and does nothing", R, settled, R],
    ["late scrollend after a reveal was cancelled does nothing", E, settled, E],
    ["a stale reveal completion cannot undo an escape", E, revealed, E],
    ["a stale reveal completion cannot restart a jump", J, revealed, J],
    ["late scrollend after the person moved away does nothing", E, settled, E],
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

  test("an escaped view in the edge is not resumed by growth above it, nor by rounding; only by a move toward the end", () => {
    const inEdge = run(E, [scrolled(200, 992, 8)]);
    expect(inEdge).toEqual(F);
    const stuck = run(E, [grew, scrolled(500, 500, 5), grew, scrolled(500, 500, 7), scrolled(500, 501, 6)]);
    expect(stuck).toEqual(E);
    expect(run(stuck, [scrolled(501, 506, 1)])).toEqual(F);
  });

  test("the control waits through growth and restores following only after settling", () => {
    expect(run(E, [pressed, grew, scrolled(300, 400, 500)])).toEqual(J);
    expect(run(J, [scrolled(400, 900, 0), settled, grew])).toEqual(F);
  });

  test("a send from history reveals, then follows the reply; a new send while the reveal is pending replaces it", () => {
    expect(run(E, [reveal, scrolled(100, 300, 600), reveal, scrolled(150, 700, 200), revealed])).toEqual(F);
  });

  test("a person who scrolls up during the reveal keeps the view where they put it; the reveal's own scroll event and a stale completion do not pull it back", () => {
    const away = run(R, [scrolled(100, 500, 400), wheel(-120), scrolled(500, 380, 520), scrolled(380, 380, 520), revealed, settled]);
    expect(away).toEqual(E);
  });
});

test("only following pins", () => {
  expect([followingOf(F), followingOf(E), followingOf(J), followingOf(R)]).toEqual([true, false, false, false]);
});

describe("what a send asks of the follow", () => {
  test.each([
    ["reading history, a new turn stored: reveal it", E, 3, 4, { type: FollowEventType.RevealRequired }],
    ["a reveal already waiting: it keeps waiting for the message", R, 3, 4, { type: FollowEventType.RevealRequired }],
    ["a jump in flight, a new turn stored: the reveal replaces the jump", J, 3, 4, { type: FollowEventType.RevealRequired }],
    ["following (at the end), a new turn stored: the pin brings it in view", F, 3, 4, { type: FollowEventType.RevealRequired }],
    ["queued or refused (nothing stored): nothing to reveal", E, 3, 3, null],
    ["a send the escape cancelled, accepted late (a store that already saw it): nothing", E, 3, 3, null],
    ["the first turn of a chat (stored at once): nothing", F, 0, 0, null],
  ])("%s", (_name, state, before, after, expected) => {
    expect(sendScrollOf(state, before, after)).toEqual(expected);
  });

});

