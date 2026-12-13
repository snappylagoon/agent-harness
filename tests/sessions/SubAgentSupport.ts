import { z } from "zod";

import { AiAgent } from "@agent-harness/agent/Agent";
import type { AiAgentOptions } from "@agent-harness/agent/Agent";
import type { AiDelegate } from "@agent-harness/agent/Delegates";
import type { Session, SessionTurn } from "@agent-harness/sessions/records/index";
import { AiToolAccess } from "@agent-harness/agent/tools/Contract";
import { tool } from "@agent-harness/agent/tools/Local";
import { ScriptedGenerator, answer, toolCall } from "../agent/EngineSupport";
import { ann, freshEnv } from "./ServicesCSupport";

export { ann, bob, until } from "./ServicesCSupport";
export { ScriptedGenerator, answer, toolCall } from "../agent/EngineSupport";

export type SubAgentWorld = Awaited<ReturnType<typeof freshEnv>> & {
  /** What the delegates' `save_note` tool wrote. */
  readonly saved: string[];
  /** How many times the lead's person was asked. */
  readonly asked: { count: number };
};

/** A tool that writes: it asks the person, and records what it wrote. */
export function noteTool(saved: string[]): ReturnType<typeof tool> {
  return tool({
    name: "save_note",
    description: "Save a note.",
    input: z.object({ text: z.string() }),
    access: AiToolAccess.Write,
    run: ({ text }) => {
      saved.push(text);
      return { saved: true };
    },
  });
}

export const lookup = tool({
  name: "lookup",
  description: "Look something up.",
  input: z.object({ key: z.string() }),
  access: AiToolAccess.Read,
  run: ({ key }) => ({ key, value: "found" }),
});

export { SlowModel } from "../agent/EngineSupport";

export function delegateAgent(id: string, generator: ScriptedGenerator, extra: Partial<AiAgentOptions> = {}): AiAgent {
  return new AiAgent(id, { model: "test:m", client: generator, ...extra });
}

/**
 * An in-memory session whose lead (a scripted model) has `delegates`. The lead's person answers `approve` to every ask,
 * and `asked` counts them.
 */
export async function subAgentWorld(
  leadScript: ConstructorParameters<typeof ScriptedGenerator>,
  delegates: (saved: string[]) => readonly AiDelegate[],
  options: { readonly approve?: boolean; readonly lead?: ScriptedGenerator } = {},
): Promise<SubAgentWorld> {
  const saved: string[] = [];
  const asked = { count: 0 };
  const approve = options.approve ?? true;
  const world = await freshEnv(options.lead ?? new ScriptedGenerator(...leadScript), {
    delegates: delegates(saved),
    approver: async () => {
      asked.count += 1;
      return approve;
    },
  });
  return { ...world, saved, asked };
}

/** The lead's one-delegate script: call `name` with `task`, then say `final`. */
export function callThenAnswer(name: string, task: string, final = "done"): ConstructorParameters<typeof ScriptedGenerator> {
  return [toolCall(name, { input: { task } }), answer(final)];
}

/** The children of the world's session, and the lead's turn they hang from. */
export async function childrenOfLead(world: SubAgentWorld, turn?: SessionTurn): Promise<readonly Session[]> {
  const children = await world.uow.sessions.childrenOf(world.session.id, { parentTurnId: turn?.id ?? null });
  await world.uow.commit();
  return children;
}


