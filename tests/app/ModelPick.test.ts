import { describe, expect, test } from "bun:test";

import { ModelKey, modelKeyOf } from "@agent-harness/app/features/chat/ModelKeys";
import { PickKind, SETTLED, finished, picked, shownChoice } from "@agent-harness/app/features/chat/ModelPick";
import type { Pick } from "@agent-harness/app/features/chat/ModelPick";

const a = { model: "p:a", reasoning: "" };
const b = { model: "p:b", reasoning: "" };
const c = { model: "p:c", reasoning: "" };
const server = { model: "p:old", reasoning: "" };

describe("model pick", () => {
  test.each([
    ["a pick on Settled is sent now and shown", SETTLED, "pick a", { kind: PickKind.Saving, shown: a, inFlight: a, queued: null }, a],
    ["a second pick while one is in flight waits, and is the one shown", { kind: PickKind.Saving, shown: a, inFlight: a, queued: null } as Pick, "pick b", { kind: PickKind.Saving, shown: b, inFlight: a, queued: b }, null],
    ["a third pick replaces the one waiting: only the last goes", { kind: PickKind.Saving, shown: b, inFlight: a, queued: b } as Pick, "pick c", { kind: PickKind.Saving, shown: c, inFlight: a, queued: c }, null],
    ["the save ends with a pick waiting: that one is sent next and stays shown", { kind: PickKind.Saving, shown: c, inFlight: a, queued: c } as Pick, "finished", { kind: PickKind.Saving, shown: c, inFlight: c, queued: null }, c],
    ["the save ends with nothing waiting: settle", { kind: PickKind.Saving, shown: a, inFlight: a, queued: null } as Pick, "finished", SETTLED, null],
    ["a stray end on Settled does nothing", SETTLED, "finished", SETTLED, null],
  ] as const)("%s", (_name, state, event, expectedState, expectedSend) => {
    const step = event === "finished" ? finished(state as Pick) : picked(state as Pick, { a, b, c }[event.slice(5) as "a"]);
    expect(step.state).toEqual(expectedState as Pick);
    expect(step.send).toEqual(expectedSend);
  });

  test("the button shows the newest pick while saving (never the old model), and the session's labels once settled", () => {
    expect(shownChoice({ kind: PickKind.Saving, shown: b, inFlight: a, queued: b }, server)).toEqual(b);
    expect(shownChoice(SETTLED, server)).toEqual(server);
  });
});

describe("model keys", () => {
  const none = { onRow: false, onStar: false, onChip: false, onSearch: false, hasRows: true };
  test.each([
    ["ArrowRight", { ...none, onRow: true }, ModelKey.RowToStar],
    ["ArrowRight", none, ModelKey.Pass],
    ["ArrowLeft", { ...none, onStar: true }, ModelKey.StarToRow],
    ["ArrowLeft", { ...none, onRow: true }, ModelKey.Pass],
    ["Enter", { ...none, onSearch: true }, ModelKey.PickFirst],
    ["Enter", { ...none, onSearch: true, hasRows: false }, ModelKey.Pass],
    ["Enter", { ...none, onRow: true }, ModelKey.Pass],
    ["ArrowDown", { ...none, onChip: true }, ModelKey.ChipToList],
    ["ArrowDown", { ...none, onChip: true, onRail: true }, ModelKey.Pass],
    ["ArrowRight", { ...none, onChip: true, onRail: true }, ModelKey.ChipToList],
    ["ArrowDown", { ...none, onSearch: true }, ModelKey.Walk],
    ["ArrowDown", { ...none, onStar: true }, ModelKey.Walk],
    ["ArrowUp", { ...none, onRow: true }, ModelKey.Walk],
    ["ArrowUp", { ...none, onChip: true }, ModelKey.Pass],
    ["x", { ...none, onRow: true }, ModelKey.Pass],
  ] as const)("%s with focus %j is %s", (key, focus, expected) => {
    expect(modelKeyOf(key, focus)).toBe(expected);
  });
});
