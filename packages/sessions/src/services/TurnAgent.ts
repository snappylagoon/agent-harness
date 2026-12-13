/** What the loop of a turn is built and resumed from: the agent definition and the run of a turn that waited. */

import type { HookRunScope } from "@agent-harness/agent";
import type { AiAgent } from "@agent-harness/agent/Agent";
import type { AiAgentConfig } from "@agent-harness/agent/records/AgentConfig";
import { type AiResolution, AiResolutionSchema, AiSuspensionSchema } from "@agent-harness/agent/records/Suspension";
import type { AiAgentResponse } from "@agent-harness/agent/Response";
import type { AiAgentRun } from "@agent-harness/agent/Run";
import type { AiMessage } from "@agent-harness/core/Messages";
import { type BuiltAgent, isBuiltAgent } from "../Agents";
import { type MemoryAccessSpec, MemoryAccessSpecSchema } from "../MemoryQuery";
import type { SessionTurn } from "../records";
import type { SessionEnv } from "./Support";
import type { TurnRequest } from "./TurnRequest";

export function isAgentResponse(item: unknown): item is AiAgentResponse {
  return typeof item === "object" && item !== null && !("kind" in item) && "status" in item && "createdAt" in item;
}

export function memoryAccess(built: unknown): MemoryAccessSpec | null {
  const definition = isBuiltAgent(built as AiAgent | BuiltAgent) ? (built as BuiltAgent).definition : {};
  const given = (definition as Record<string, unknown>)["memory_access"] ?? (definition as Record<string, unknown>)["memoryAccess"];
  return given !== undefined && given !== null && Object.keys(given as object).length > 0
    ? MemoryAccessSpecSchema.parse(given)
    : null;
}

/**
 * The run of a turn that waited: the transcript it stopped with (the history, then its own stored messages, open calls
 * included) and what arrived for it. Where the turn's own messages begin is where the history ends *now*, so a window that
 * moved since does not matter.
 */
export async function resumption(
  env: SessionEnv,
  agent: AiAgent,
  turn: SessionTurn,
  history: readonly AiMessage[],
  request: TurnRequest,
  settings: AiAgentConfig,
  seq: number,
  hooks: HookRunScope | null = null,
): Promise<{ readonly run: AiAgentRun }> {
  const stored = [...(await env.uow.messages.ofTurns([turn.id]))].sort((a, b) => a.sequence - b.sequence);
  const messages = [...history, ...stored.map((each) => each.message)];
  // after the session layer's lines of this run
  const suspension = { ...AiSuspensionSchema.parse(turn.suspension), turnStart: history.length, seq };
  const resolutions: readonly AiResolution[] = AiResolutionSchema.array().parse(turn.resolutions);
  const resumedRun = agent.resume(messages, suspension, resolutions, {
    caller: request.caller,
    instructions: request.instructions,
    stream: request.stream,
    metadata: request.metadata,
    settings,
    traceparent: request.traceparent,
    hooks,
  });
  return { run: resumedRun };
}
