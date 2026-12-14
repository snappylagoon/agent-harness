/**
 * What the session actions that run an operation by hand share (`runSessionOperation`: the automatic title and the summary): the session's agent, built for
 * the session's own settings, and a context over some of its stored messages that carries those settings (the model and the
 * `operations.*` of the type's layer under the session's), so the operation runs with the prompt, model and knobs the automatic
 * path would give it.
 */

import { aiAgentConfigOverriddenBy, aiContextSettingsLifted, operationSettings } from "@agent-harness/agent";
import { OPERATIONS } from "@agent-harness/core";
import type { AiAgent, AiAgentContext, OperationsSettings } from "@agent-harness/agent";
import type { AiCaller, AiMessage } from "@agent-harness/core";
import { isBuiltAgent } from "../Agents";
import { withReading } from "../Spec";
import { SessionRefused } from "../Errors";
import type { Session } from "../records";
import type { SessionEnv } from "./Support";
import { loadRunSettings, withSessionOperations } from "./TurnStart";

export type OperationContext = {
  readonly agent: AiAgent;
  readonly context: AiAgentContext;
  /** The `guidance` option of `operations.title` in the session's settings, when it has one. */
  readonly titleGuidance: string | null;
  /** The `operations` settings in force for the session (the type's layer under the session's) and the agent's main model: what a run of an operation starts from. */
  readonly operations: OperationsSettings | undefined;
  readonly main: string;
};

/**
 * The agent of `session` (its commit goes nowhere: nothing here is a turn). Its source reads the session's project binding through the `reading` guard,
 * here the caller's own unit: without one it opens a second unit, which on a single-connection store waits for the lease the caller holds (a hang).
 * Returns that agent and a context over `history` that carries the session's settings.
 */
export async function operationContext(env: SessionEnv, session: Session, history: readonly AiMessage[], caller: AiCaller): Promise<OperationContext> {
  if (env.agents === null) {
    throw new SessionRefused("no_agent_source", "this environment has no agent source: nothing can run an operation");
  }
  const { config, runtime, binding } = await loadRunSettings(env, session);
  const built = await env.agents.agentFor(session, config, { runtime, commit: withReading(async () => undefined, async (read) => await read(env.uow)), binding: binding ?? null });
  const agent: AiAgent = isBuiltAgent(built) ? built.agent : built;
  const model = config.agent?.generation?.text?.model ?? null;
  const made = await agent.contextFrom(history, { model, conversationId: session.id.replaceAll("-", "") });
  if ("kind" in made && "code" in made) {
    throw new SessionRefused("history_unusable", `the stored history cannot be used: ${made.message}`);
  }
  const context = made as AiAgentContext;
  const operations = withSessionOperations(aiAgentConfigOverriddenBy(agent.settings, config.agent), config).operations;
  const settings = aiContextSettingsLifted(context.settings, operations);
  return {
    agent,
    context: { ...context, settings, turn: { ...context.turn, caller, settings } },
    titleGuidance: operationSettings(config.operations, OPERATIONS["title.generate"].id).options.guidance ?? null,
    operations,
    main: settings.modelId,
  };
}
