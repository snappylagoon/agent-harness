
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
  readonly titleGuidance: string | null;
  readonly operations: OperationsSettings | undefined;
  readonly main: string;
};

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
