import { describe, expect, test } from "bun:test";

import { SessionDelegateRunner, takeChildStartSlot } from "@agent-harness/sessions/services/SessionSubAgents";
import { executeTurn, startTurn } from "@agent-harness/sessions/services/SessionTurns";
import { ScriptedGenerator, delegateAgent, subAgentWorld } from "./SubAgentSupport";

const STOP = "stop after the point under test";

type Point = "before the child is made" | "before the child turn runs";

/**
 * The host driver is synchronous, so the awaits of a delegate start are microtasks: N children that start together
 * keep the event loop busy as one stretch. A timer set at the point must fire before the runner goes on.
 */
async function timerFiredAt(point: Point): Promise<boolean> {
  const world = await subAgentWorld([], () => []);
  let fired = false;
  const arm = (): void => {
    fired = false;
    setTimeout(() => {
      fired = true;
    }, 0);
  };
  let seen: boolean | null = null;
  const turns = {
    startTurn: ((env, input) => {
      if (point === "before the child is made") {
        seen = fired;
        throw new Error(STOP);
      }
      arm();
      return startTurn(env, input);
    }) as typeof startTurn,
    executeTurn: ((): never => {
      seen = fired;
      throw new Error(STOP);
    }) as typeof executeTurn,
  };
  const runner = new SessionDelegateRunner(world.env, turns, world.session.id, "turn");
  const delegate = { name: "researcher", description: "Finds.", agent: delegateAgent("researcher", new ScriptedGenerator()) };
  if (point === "before the child is made") arm();
  await expect(
    runner.run({ delegate, task: "find", callId: "call", caller: null, approver: null, signal: undefined, instructions: undefined, budget: { maxSteps: 3, maxSeconds: 30 } }),
  ).rejects.toThrow(STOP);
  return seen === true;
}

describe("a delegate start lets the event loop turn between whole units of work", () => {
  const points: Point[] = ["before the child is made", "before the child turn runs"];
  test.each(points)("a timer set at the point fires %s", async (point) => {
    expect(await timerFiredAt(point)).toBe(true);
  });
});

describe("the child turns of one batch get start slots one gap apart", () => {
  const gap = 40;
  const cases: { name: string; readies: number[]; slots: number[] }[] = [
    { name: "four children ready together", readies: [0, 0, 0, 0], slots: [0, 40, 80, 120] },
    { name: "children ready a little apart", readies: [0, 10, 20], slots: [0, 40, 80] },
    { name: "a child ready after the queue drained", readies: [0, 0, 500], slots: [0, 40, 500] },
  ];
  test.each(cases)("$name", ({ readies, slots }) => {
    let nextFree = 0;
    const taken = readies.map((now) => {
      const slot = takeChildStartSlot(now, nextFree, gap);
      nextFree = slot.nextFree;
      return slot.at;
    });
    expect(taken).toEqual(slots);
  });
});
