import { expect, test } from "bun:test";

import { SessionTurnState } from "@agent-harness/sessions/records/index";
import { isBuiltAgent } from "@agent-harness/sessions/Agents";
import { executeTurn, startTurn } from "@agent-harness/sessions/services/SessionTurns";
import { ScriptedGenerator, answer } from "../agent/EngineSupport";
import { ann, freshEnv } from "./ServicesCSupport";

// Rebuilding the history must use the session's model: a CLI harness refuses the agent's default catalogue model.
test("an earlier history is rebuilt with the session's chosen model", async () => {
  const { env, uow, session } = await freshEnv(new ScriptedGenerator(answer("one"), answer("two")));
  const asked: string[] = [];
  const source = env.agents!;
  (env as { agents: typeof source }).agents = {
    agentFor: async (...args) => {
      const built = await source.agentFor(...args);
      const agent = isBuiltAgent(built) ? built.agent : built;
      const contextFrom = agent.contextFrom.bind(agent);
      agent.contextFrom = (messages, options) => { asked.push(String(options?.model)); return contextFrom(messages, options); };
      return built;
    },
  };
  session.labels = { model: "test:chosen" };
  await uow.sessions.save(session);
  await uow.commit();
  for (const message of ["first", "second"]) {
    const started = await startTurn(env, { caller: ann, sessionId: session.id, message });
    await executeTurn(env, { turnId: started.turn!.id });
    expect((await uow.turns.get(started.turn!.id))?.state).toBe(SessionTurnState.FinalAnswer);
  }
  expect(asked).toEqual(["test:chosen"]);
});
