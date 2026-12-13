import { expect, test } from "bun:test";

import { SessionDelegateRunner } from "@agent-harness/sessions/services/SessionSubAgents";
import { executeTurn, startTurn } from "@agent-harness/sessions/services/SessionTurns";
import { ScriptedGenerator, delegateAgent, subAgentWorld } from "./SubAgentSupport";

test("a child's unit is let go when its set-up throws", async () => {
  const world = await subAgentWorld([], () => []);
  let letGo = 0;
  // a child unit whose first statement fails, and that counts how it is ended
  const child = new Proxy(world.uow, {
    get: (target, property) => {
      if (property === "sessionTypes") {
        return { ensure: async (): Promise<void> => { throw new Error("the type could not be made"); } };
      }
      if (property === "rollback" || property === "commit") {
        return async (): Promise<void> => {
          letGo += 1;
          await (target as never as Record<string, () => Promise<void>>)[property]!();
        };
      }
      return (target as never)[property as never];
    },
  });
  const runner = new SessionDelegateRunner({ ...world.env, openUnit: () => child }, { startTurn, executeTurn }, world.session.id, "turn");
  const delegate = { name: "researcher", description: "Finds.", agent: delegateAgent("researcher", new ScriptedGenerator()) };
  await expect(
    runner.run({ delegate, task: "find", callId: "call", caller: null, approver: null, signal: undefined, instructions: undefined, budget: { maxSteps: 3, maxSeconds: 30 } }),
  ).rejects.toThrow("the type could not be made");
  expect(letGo).toBe(1);
});
