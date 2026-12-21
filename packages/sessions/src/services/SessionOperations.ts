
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

export type RunSettings = Awaited<ReturnType<typeof loadRunSettings>>;

/** Reads what the agent needs from the database. Run it in a unit; build the agent after the unit is released. */
export async function runSettingsOf(env: SessionEnv, session: Session): Promise<RunSettings> {
  return await loadRunSettings(env, session);
}

export async function operationContext(env: SessionEnv, session: Session, history: readonly AiMessage[], caller: AiCaller): Promise<OperationContext> {
  return await operationContextFor(env, session, await loadRunSettings(env, session), history, caller, async (read) => await read(env.uow));
}

/**
 * Builds the agent and its context. The agent source may read the database by itself (a personality, a binding),
 * so a caller that must not hold the connection passes a `reading` that opens its own unit.
 */
export async function operationContextFor(
  env: Pick<SessionEnv, "agents">,
  session: Session,
  run: RunSettings,
  history: readonly AiMessage[],
  caller: AiCaller,
  reading: Parameters<typeof withReading>[1],
): Promise<OperationContext> {
  if (env.agents === null) {
    throw new SessionRefused("no_agent_source", "this environment has no agent source: nothing can run an operation");
  }
  const { config, runtime, binding } = run;
  const built = await env.agents.agentFor(session, config, { runtime, commit: withReading(async () => undefined, reading), binding: binding ?? null });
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
