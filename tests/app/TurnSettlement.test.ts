import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { act, createElement } from "react";

import { AttentionTier } from "@agent-harness/client-sdk";
import { EventType } from "@agent-harness/event-bus";
import { createQueryClient, keys } from "@agent-harness/app/client/Query";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { useFollow } from "@agent-harness/app/features/chat/useFollow";
import { busTiming, startBusInvalidation } from "@agent-harness/app/features/events/useBusInvalidation";
import { createVisibleInvalidator } from "@agent-harness/app/features/events/VisibleInvalidate";
import type { VisibilityDoc } from "@agent-harness/app/features/events/VisibleInvalidate";
import { applyTurnEventToAttentionMap } from "@agent-harness/app/features/sidebar/AttentionTiers";
import type { AttentionItem } from "@agent-harness/app/features/sidebar/Grouping";
import { FeedKind } from "@agent-harness/app/feed/Kinds";
import type { FeedLine } from "@agent-harness/app/feed/Reducer";
import { TurnStage } from "@agent-harness/app/feed/TurnStage";

import { sleep, until } from "./CountingClient";
import { cleanup, releaseDom, render, waitFor } from "./Dom";

releaseDom();

const T0 = "2026-12-24T10:00:00.000Z";
const T1 = "2026-12-24T10:00:05.000Z";

const item = (sessionId: string, tier: AttentionTier, overrides: Partial<AttentionItem> = {}): AttentionItem => ({
  sessionId,
  tier,
  stampedAt: T0,
  lastActivityAt: T0,
  restored: false,
  ...overrides,
});

describe("applyTurnEventToAttentionMap", () => {
  const cases: readonly (readonly [
    label: string,
    initialTier: AttentionTier,
    type: string,
    data: Record<string, unknown>,
    expectedTier: AttentionTier,
  ])[] = [
    ["TurnStarted sets Working", AttentionTier.Idle, EventType.TurnStarted, { session_id: "s1", state: TurnStage.Running }, AttentionTier.Working],
    ["TurnWaiting sets NeedsInput", AttentionTier.Working, EventType.TurnWaiting, { session_id: "s1", state: TurnStage.AwaitingApproval }, AttentionTier.NeedsInput],
    ["SessionQuestionAsked sets NeedsInput", AttentionTier.Working, EventType.SessionQuestionAsked, { session_id: "s1", state: TurnStage.AwaitingInput }, AttentionTier.NeedsInput],
    ["SessionApprovalAsked sets NeedsInput", AttentionTier.Working, EventType.SessionApprovalAsked, { session_id: "s1", state: TurnStage.AwaitingApproval }, AttentionTier.NeedsInput],
    ["TurnEnded with final_answer sets RecentlyDone", AttentionTier.Working, EventType.TurnEnded, { session_id: "s1", state: TurnStage.FinalAnswer }, AttentionTier.RecentlyDone],
    ["TurnEnded with outcome=final_answer sets RecentlyDone", AttentionTier.Working, EventType.TurnEnded, { session_id: "s1", outcome: TurnStage.FinalAnswer }, AttentionTier.RecentlyDone],
    ["TurnEnded with completed engine outcome sets RecentlyDone", AttentionTier.Working, EventType.TurnEnded, { session_id: "s1", state: "completed" }, AttentionTier.RecentlyDone],
    ["TurnEnded with exhausted sets Idle", AttentionTier.Working, EventType.TurnEnded, { session_id: "s1", state: TurnStage.Exhausted }, AttentionTier.Idle],
    ["TurnEnded with timed_out sets Idle", AttentionTier.Working, EventType.TurnEnded, { session_id: "s1", state: TurnStage.TimedOut }, AttentionTier.Idle],
    ["TurnFailed sets Idle", AttentionTier.Working, EventType.TurnFailed, { session_id: "s1", state: TurnStage.Failed }, AttentionTier.Idle],
    ["TurnCancelled sets Idle", AttentionTier.Working, EventType.TurnCancelled, { session_id: "s1", state: TurnStage.Canceled }, AttentionTier.Idle],
  ];

  test.each(cases)("%s", (_label, initialTier, type, data, expectedTier) => {
    const current = new Map<string, AttentionItem>([
      ["s1", item("s1", initialTier, { restored: true })],
      ["s2", item("s2", AttentionTier.Idle)],
    ]);
    const next = applyTurnEventToAttentionMap(current, { type, time: T1, data });
    expect(next).not.toBe(current);
    expect(next.get("s1")).toEqual({
      sessionId: "s1",
      tier: expectedTier,
      stampedAt: T1,
      lastActivityAt: T1,
      restored: false,
    });
    expect(next.get("s2")).toBe(current.get("s2"));
  });

  test("returns the same map reference when the session is absent, session_id is missing, event is unrelated, or nothing changed", () => {
    const current = new Map<string, AttentionItem>([["s1", item("s1", AttentionTier.Working)]]);
    expect(applyTurnEventToAttentionMap(current, { type: EventType.TurnEnded, time: T1, data: { session_id: "other", state: TurnStage.FinalAnswer } })).toBe(current);
    expect(applyTurnEventToAttentionMap(current, { type: EventType.TurnEnded, time: T1, data: { state: TurnStage.FinalAnswer } })).toBe(current);
    expect(applyTurnEventToAttentionMap(current, { type: EventType.TurnEnded, time: T1, data: { session_id: "   ", state: TurnStage.FinalAnswer } })).toBe(current);
    expect(applyTurnEventToAttentionMap(current, { type: EventType.SessionUpdated, time: T1, data: { session_id: "s1" } })).toBe(current);
    expect(applyTurnEventToAttentionMap(current, { type: EventType.TurnStarted, time: T0, data: { session_id: "s1" } })).toBe(current);
  });

  test("keeps existing timestamps when event.time is absent or invalid and preserves stampedAt when tier does not change", () => {
    const current = new Map<string, AttentionItem>([["s1", item("s1", AttentionTier.Working)]]);
    const noTime = applyTurnEventToAttentionMap(current, { type: EventType.TurnEnded, data: { session_id: "s1", state: TurnStage.FinalAnswer } });
    expect(noTime.get("s1")).toEqual({ sessionId: "s1", tier: AttentionTier.RecentlyDone, stampedAt: T0, lastActivityAt: T0, restored: false });

    const sameTierNewTime = applyTurnEventToAttentionMap(current, { type: EventType.TurnStarted, time: T1, data: { session_id: "s1" } });
    expect(sameTierNewTime.get("s1")).toEqual({ sessionId: "s1", tier: AttentionTier.Working, stampedAt: T0, lastActivityAt: T1, restored: false });
  });
});

describe("0ms sidebar attention settlement on bus turn events", () => {
  const savedTiming = { ...busTiming };
  const stops: (() => void)[] = [];

  beforeEach(() => {
    // Use a long debounce window so any test pass proves the update bypassed busTiming.debounceMs.
    Object.assign(busTiming, { debounceMs: 500, busyDebounceMs: 1_000, firstPauseMs: 20, longestPauseMs: 50, swapWaitMs: 5_000 });
  });

  afterEach(() => {
    while (stops.length > 0) stops.pop()!();
    Object.assign(busTiming, savedTiming);
    cleanup();
  });

  test.each(["visible", "hidden"] as const)(
    "flips cached sessions.attention out of Working immediately (before busTiming.debounceMs) when document is %s",
    async (visibilityState) => {
      const demo = createDemoBackend({ validate: true });
      const queries = createQueryClient();
      const attentionKey = keys.sessions.attention("p1");
      queries.setQueryData<ReadonlyMap<string, AttentionItem>>(
        attentionKey,
        new Map([["s1", item("s1", AttentionTier.Working)]]),
      );

      let invalidated = 0;
      const doc: VisibilityDoc = {
        visibilityState,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
      };
      const visible = createVisibleInvalidator(
        {
          invalidateQueries: (filters) => {
            invalidated += 1;
            return queries.invalidateQueries(filters);
          },
        },
        doc,
      );
      stops.push(() => visible.stop());

      let subscribed = false;
      const events = Object.create(demo.client.events) as typeof demo.client.events;
      events.subscribe = (params, options) => {
        subscribed = true;
        return demo.client.events.subscribe(params, options);
      };
      const client = { ...demo.client, events } as typeof demo.client;

      stops.push(startBusInvalidation(client, visible.invalidate, { queries }));
      await until(() => subscribed, "bus subscription opened");
      await sleep(10);
      const invalidationsBefore = invalidated;

      await demo.bus.publish({
        type: EventType.TurnEnded,
        source: "host",
        subject: "s1",
        time: T1,
        data: { session_id: "s1", turn_id: "t1", state: TurnStage.FinalAnswer },
      });

      await until(
        () => queries.getQueryData<ReadonlyMap<string, AttentionItem>>(attentionKey)?.get("s1")?.tier === AttentionTier.RecentlyDone,
        "0ms optimistic attention update",
        150,
      );

      // The 500ms debounce timer must not have flushed yet, proving the update happened synchronously on the event.
      expect(invalidated).toBe(invalidationsBefore);
      expect(queries.getQueryData<ReadonlyMap<string, AttentionItem>>(attentionKey)?.get("s1")).toEqual({
        sessionId: "s1",
        tier: AttentionTier.RecentlyDone,
        stampedAt: T1,
        lastActivityAt: T1,
        restored: false,
      });
    },
  );
});

describe("useFollow immediate flush on terminal/persistence/waiting feed events", () => {
  const restoreGlobals: (() => void)[] = [];

  afterEach(() => {
    while (restoreGlobals.length > 0) restoreGlobals.pop()!();
    cleanup();
  });

  function stallFrames() {
    const g = globalThis as unknown as Record<string, unknown>;
    const savedRaf = g["requestAnimationFrame"];
    const savedCaf = g["cancelAnimationFrame"];
    const pending = new Map<number, () => void>();
    let nextId = 1;
    g["requestAnimationFrame"] = (run: () => void) => {
      const id = nextId++;
      pending.set(id, run);
      return id;
    };
    g["cancelAnimationFrame"] = (id: number) => {
      pending.delete(id);
    };
    restoreGlobals.push(() => {
      g["requestAnimationFrame"] = savedRaf;
      g["cancelAnimationFrame"] = savedCaf;
    });
    return { pending };
  }

  function controlledFeed() {
    const queue: FeedLine[] = [];
    let wake: (() => void) | undefined;
    let closed = false;
    return {
      push: (...items: FeedLine[]) => {
        queue.push(...items);
        wake?.();
        wake = undefined;
      },
      stream: {
        async *[Symbol.asyncIterator]() {
          while (!closed) {
            if (queue.length === 0) await new Promise<void>((resolve) => { wake = resolve; });
            while (!closed && queue.length > 0) yield queue.shift()!;
          }
        },
        close: async () => {
          closed = true;
          wake?.();
        },
      },
    };
  }

  test("a late refresh of a finished turn cannot stop its successor", async () => {
    const client = { turns: { follow: () => controlledFeed().stream } };
    let latest!: ReturnType<typeof useFollow>;
    function Probe() {
      latest = useFollow(client as never, "s1");
      return null;
    }
    render(createElement(Probe));
    await act(async () => {
      latest.follow("t1", "first");
      latest.follow("t2", "next");
      latest.clear("t1");
    });
    expect(latest.turnId).toBe("t2");
  });

  const line = (seq: number, kind: string, extra: Record<string, unknown> = {}): FeedLine => ({
    e: { seq, kind, turnId: "t1", at: new Date(2026, 11, 24, 10, 0, seq).toISOString(), ...extra },
  });

  test.each([
    [FeedKind.turnEnded, { state: TurnStage.FinalAnswer }],
    [FeedKind.turnPersisted, { state: TurnStage.FinalAnswer }],
    [FeedKind.turnSuspended, { state: TurnStage.AwaitingApproval }],
    [FeedKind.toolApprovalRequested, { callId: "c1", askId: "a1", toolName: "bash" }],
    [FeedKind.askRequested, { askId: "a1", questions: [] }],
  ] as const)("%s flushes immediately without waiting for browserFrames", async (kind, extra) => {
    const frames = stallFrames();
    const feed = controlledFeed();
    const client = { turns: { follow: () => feed.stream } };
    let latest: ReturnType<typeof useFollow> | null = null;
    const Probe = () => {
      latest = useFollow(client as never, "s1", true);
      return null;
    };
    render(createElement(Probe));
    await act(async () => {
      latest!.follow("t1", "hello");
    });

    // Push a non-terminal delta first; with stalled rAF it stays queued in browserFrames.
    await act(async () => {
      feed.push(line(1, FeedKind.modelDelta, { delta: { kind: "text", text: "partial" } }));
    });
    await waitFor(() => expect(frames.pending.size).toBe(1));
    expect(latest!.live?.lastSeq).toBe(0);

    // Pushing the immediate-flush event cancels the pending frame and flushes both lines synchronously.
    await act(async () => {
      feed.push(line(2, kind, extra));
    });
    await waitFor(() => expect(latest!.live?.lastSeq).toBe(2));
    expect(frames.pending.size).toBe(0);
  });
});
