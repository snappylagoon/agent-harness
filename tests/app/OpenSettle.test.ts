import { describe, expect, test } from "bun:test";

import { HOLDING, LOADING, OpenSettleEventKind as E, OpenSettleKind as K, SETTLE_FRAMES, SETTLE_MAX_MS, SHOWN, isHidden, reduceOpenSettle } from "@agent-harness/app/features/chat/OpenSettle";
import type { OpenSettleEvent, OpenSettleState } from "@agent-harness/app/features/chat/OpenSettle";

const positioning = (still = 0): OpenSettleState => ({ kind: K.Positioning, still });
const frame = (atEnd: boolean, elapsedMs = 16): OpenSettleEvent => ({ kind: E.Frame, atEnd, elapsedMs });

describe("how a chat opens", () => {
  test.each<[string, OpenSettleState, OpenSettleEvent, OpenSettleState]>([
    ["loading: ready starts positioning", LOADING, { kind: E.Ready }, positioning(0)],
    ["loading: a frame changes nothing", LOADING, frame(true), LOADING],
    ["loading: input changes nothing", LOADING, { kind: E.Input }, LOADING],
    ["loading: the timer changes nothing", LOADING, { kind: E.TimedOut }, LOADING],
    ["loading: arrived turns are held", LOADING, { kind: E.Arrived }, HOLDING],
    ["holding: ready starts positioning", HOLDING, { kind: E.Ready }, positioning(0)],
    ["holding: a frame changes nothing", HOLDING, frame(true), HOLDING],
    ["holding: the timer shows the chat", HOLDING, { kind: E.TimedOut }, SHOWN],
    ["holding: a person's input shows the chat", HOLDING, { kind: E.Input }, SHOWN],
    ["positioning: arrived is stale", positioning(1), { kind: E.Arrived }, positioning(1)],
    ["shown: arrived is stale", SHOWN, { kind: E.Arrived }, SHOWN],
    ["positioning: a frame at the end counts as still", positioning(0), frame(true), positioning(1)],
    ["positioning: a frame off the end starts the count again", positioning(1), frame(false), positioning(0)],
    ["positioning: the last still frame shows the chat", positioning(SETTLE_FRAMES - 1), frame(true), SHOWN],
    ["positioning: the time limit shows the chat even off the end", positioning(0), frame(false, SETTLE_MAX_MS), SHOWN],
    ["positioning: the timer shows the chat", positioning(0), { kind: E.TimedOut }, SHOWN],
    ["positioning: a person's input shows the chat", positioning(0), { kind: E.Input }, SHOWN],
    ["positioning: a second ready is stale", positioning(1), { kind: E.Ready }, positioning(1)],
    ["shown: ready is stale", SHOWN, { kind: E.Ready }, SHOWN],
    ["shown: a frame is stale", SHOWN, frame(false), SHOWN],
    ["shown: input is stale", SHOWN, { kind: E.Input }, SHOWN],
  ])("%s", (_what, state, event, expected) => {
    expect(reduceOpenSettle(state, event)).toEqual(expected);
  });

  test("a chat whose end holds still shows after exactly SETTLE_FRAMES frames", () => {
    let state: OpenSettleState = reduceOpenSettle(LOADING, { kind: E.Ready });
    let frames = 0;
    while (state.kind !== K.Shown) {
      state = reduceOpenSettle(state, frame(true));
      frames += 1;
    }
    expect(frames).toBe(SETTLE_FRAMES);
  });

  test("only the holding and positioning states are hidden", () => {
    expect([LOADING, HOLDING, positioning(), SHOWN].map(isHidden)).toEqual([false, true, true, false]);
  });
});
