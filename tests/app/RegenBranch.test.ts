import { describe, expect, test } from "bun:test";

import { RegenEventKind, RegenKind, branchPrefix, pendingTurnId, reduceRegen, regenIdle, requestShown, seededThread, slotKeyOf } from "@agent-harness/app/features/chat/RegenBranch";
import type { RegenEvent, RegenRequest, RegenState } from "@agent-harness/app/features/chat/RegenBranch";


const request = (nonce: number, text: string | null = null): RegenRequest => ({ nonce, targetTurnId: "t3", text, baseTimelineId: "tl-base", timelineId: `tl-${nonce}`, externalRef: `ref-${nonce}` });
const requested = (nonce: number, text: string | null = null): RegenEvent => ({ type: RegenEventKind.Requested, request: request(nonce, text) });
const accepted = (nonce: number): RegenEvent => ({ type: RegenEventKind.Accepted, nonce, turnId: "real", timelineId: `tl-${nonce}` });
const rejected = (nonce: number): RegenEvent => ({ type: RegenEventKind.Rejected, nonce, error: "boom" });
const navigated: RegenEvent = { type: RegenEventKind.Navigated };
const dismissed: RegenEvent = { type: RegenEventKind.Dismissed };

const optimistic = reduceRegen(regenIdle, requested(1, "edited"));
const confirmed = reduceRegen(optimistic, accepted(1));
const failed = reduceRegen(optimistic, rejected(1));
const abandoned = reduceRegen(optimistic, navigated);

describe("reduceRegen", () => {
  test.each<[string, RegenState, RegenEvent, RegenKind, boolean]>([
    ["press from idle", regenIdle, requested(2), RegenKind.Optimistic, false],
    ["press again while in flight (duplicate)", optimistic, requested(2), RegenKind.Optimistic, true],
    ["press after confirmed", confirmed, requested(2), RegenKind.Optimistic, false],
    ["press after failed", failed, requested(2), RegenKind.Optimistic, false],
    ["press after abandoned", abandoned, requested(2), RegenKind.Optimistic, false],
    ["server accepts", optimistic, accepted(1), RegenKind.Confirmed, false],
    ["server accepts a stale request", optimistic, accepted(9), RegenKind.Optimistic, true],
    ["server accepts twice (duplicate delivery)", confirmed, accepted(1), RegenKind.Confirmed, true],
    ["server accepts when idle", regenIdle, accepted(1), RegenKind.Idle, true],
    ["server accepts after the person left", abandoned, accepted(1), RegenKind.Abandoned, true],
    ["server refuses", optimistic, rejected(1), RegenKind.Failed, false],
    ["server refuses a stale request", optimistic, rejected(9), RegenKind.Optimistic, true],
    ["server refuses after the person left", abandoned, rejected(1), RegenKind.Abandoned, true],
    ["leave while in flight", optimistic, navigated, RegenKind.Abandoned, false],
    ["leave after confirmed", confirmed, navigated, RegenKind.Idle, false],
    ["leave after failed", failed, navigated, RegenKind.Idle, false],
    ["leave when idle", regenIdle, navigated, RegenKind.Idle, true],
    ["dismiss a failure", failed, dismissed, RegenKind.Idle, false],
    ["dismiss while in flight", optimistic, dismissed, RegenKind.Optimistic, true],
    ["dismiss after confirmed", confirmed, dismissed, RegenKind.Confirmed, true],
  ])("%s", (_name, from, event, kind, unchanged) => {
    const next = reduceRegen(from, event);
    expect(next.kind).toBe(kind);
    expect(next === from).toBe(unchanged);
  });

  test("a refusal keeps the edited text for the person's next try", () => {
    expect(failed).toMatchObject({ kind: RegenKind.Failed, text: "edited", error: "boom" });
  });
});

describe("the branch drawn at once", () => {
  test.each([null, "edited"])("a confirmed branch cannot recreate a pending card when its turn leaves the page (%s)", text => {
    const pending = reduceRegen(regenIdle, requested(1, text));
    expect(requestShown(pending)?.targetTurnId).toBe("t3");
    const real = reduceRegen(pending, accepted(1));
    expect(requestShown(real)).toBeNull();
  });

  const item = (id: string) => ({ turn: { id }, messages: [], toolCalls: [], separators: [] });
  const current = { timeline: { id: "tl-base", sessionId: "s" }, items: [item("t1"), item("t2"), item("t3"), item("t4")], nextCursor: null } as unknown as Parameters<typeof seededThread>[0];

  test.each([
    ["t3", ["t1", "t2"]],
    ["t1", []],
  ])("the prefix of %s is the turns before it", (target, expected) => {
    expect(branchPrefix(current.items, target)?.map((one) => one.turn.id)).toEqual(expected);
  });

  test("a target that is not in the thread seeds nothing", () => {
    expect(seededThread(current, { ...request(1), targetTurnId: "nope" })).toBeNull();
  });

  test("the seeded thread keeps the item objects and names the new timeline", () => {
    const seeded = seededThread(current, request(1))!;
    expect(seeded.items[0]).toBe(current.items[0]);
    expect(seeded.timeline).toMatchObject({ id: "tl-1", parentTimelineId: "tl-base", branchedFromTurnId: "t2", branchReason: "regenerate" });
    expect(seededThread(current, request(2, "new"))!.timeline.branchReason).toBe("edit");
  });

  test("the card of the branch's last place has one key before and after the server names the turn", () => {
    const before = slotKeyOf(optimistic, pendingTurnId(1));
    const after = slotKeyOf(confirmed, "real");
    expect(after).toBe(before);
    expect(slotKeyOf(confirmed, "t2")).toBe("t2");
    expect(slotKeyOf(regenIdle, "t2")).toBe("t2");
  });
});
