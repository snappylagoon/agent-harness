import { describe, expect, test } from "bun:test";

import { firstSlotKey, firstTurnId, firstTurnView, isFirstTurnId, phaseOfSendStep, slotOf, storedFirst } from "@agent-harness/app/features/chat/FirstTurn";
import { SendStep } from "@agent-harness/app/features/chat/SendSteps";
import { LiveTurnPhase } from "@agent-harness/app/feed/TurnStatus";


describe("the first turn's slot key", () => {
  const drawn = firstTurnId("r1");
  test.each([
    { name: "the drawn card", turnId: drawn, firstRef: "r1", storedId: null, key: firstSlotKey("r1") },
    { name: "the stored turn that replaces it takes the same key", turnId: "turn-9", firstRef: "r1", storedId: "turn-9", key: firstSlotKey("r1") },
    { name: "another turn keeps its own id (null: the regen rule decides)", turnId: "turn-3", firstRef: "r1", storedId: "turn-9", key: null },
    { name: "no first send: nothing is renamed", turnId: "turn-9", firstRef: null, storedId: null, key: null },
  ])("$name", ({ turnId, firstRef, storedId, key }) => {
    expect(slotOf(turnId, firstRef, storedId)).toBe(key);
  });

  test("the drawn id is told apart from a host id", () => {
    expect(isFirstTurnId(drawn)).toBe(true);
    expect(isFirstTurnId("turn-9")).toBe(false);
  });
});

describe("storedFirst", () => {
  const items = [{ turn: { id: "t1", externalRef: null } }, { turn: { id: "t2", externalRef: "r1" } }];
  test.each([
    { name: "a read that holds the ref", items, ref: "r1", id: "t2" },
    { name: "a read that does not", items, ref: "r2", id: null },
    { name: "no read yet", items: undefined, ref: "r1", id: null },
  ])("$name", ({ items: held, ref, id }) => {
    expect(storedFirst(held, ref)?.id ?? null).toBe(id);
  });
});

test("the drawn card shows the person's text and is running", () => {
  const view = firstTurnView("r1", "Hello there");
  expect(view).toMatchObject({ turnId: firstTurnId("r1"), userText: "Hello there", live: true });
});
