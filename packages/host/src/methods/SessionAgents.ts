/**
 * The host methods of a session's agent binding (docs/AGENTS.md, "Binding"): get, bind, unbind, history. Functions over the host;
 * `Host.ts` delegates in one line each. The catalog bind reads is the host's (`hostAgentCatalog`, the `agents` registry); with no
 * agents plugin mounted nothing can be bound (`agent_not_found`).
 */

import { bindSessionAgent, getSessionAgent, listSessionAgentHistory, unbindSessionAgent } from "@agent-harness/sessions/services";
import type {
  BindSessionAgentInput,
  BindSessionAgentOutput,
  GetSessionAgentInput,
  GetSessionAgentOutput,
  UnbindSessionAgentOutput,
} from "@agent-harness/sessions/services";
import type { SessionAgent } from "@agent-harness/sessions";
import type { IHost } from "../Host";

export type { BindSessionAgentInput, BindSessionAgentOutput, GetSessionAgentInput, GetSessionAgentOutput, UnbindSessionAgentOutput };

export async function getAgentBinding(host: IHost, input: GetSessionAgentInput): Promise<GetSessionAgentOutput> {
  return await host.withEnv((env) => getSessionAgent(env, input));
}

export async function bindAgent(host: IHost, input: BindSessionAgentInput): Promise<BindSessionAgentOutput> {
  return await host.withEnv((env) => bindSessionAgent(env, input));
}

export async function unbindAgent(host: IHost, input: GetSessionAgentInput): Promise<UnbindSessionAgentOutput> {
  return await host.withEnv((env) => unbindSessionAgent(env, input));
}

export async function agentBindingHistory(host: IHost, input: GetSessionAgentInput): Promise<{ readonly items: readonly SessionAgent[] }> {
  return await host.withEnv((env) => listSessionAgentHistory(env, input));
}
