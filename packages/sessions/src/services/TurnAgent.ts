import type { IAiCompactionHost } from "@agent-harness/agent";

import {
  type HookRunScope,
  type AiAgent,
  type AiAgentConfig,
  type AiResolution,
  AiResolutionSchema,
  AiSuspensionSchema,
  type AiAgentResponse,
  type AiAgentRun,
  type IAiSteerDelivery,
} from "@agent-harness/agent";
import type { AiMessage } from "@agent-harness/core";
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

export async function resumption(
  env: SessionEnv,
  agent: AiAgent,
  turn: SessionTurn,
  history: readonly AiMessage[],
  request: TurnRequest,
  settings: AiAgentConfig,
  seq: number,
  hooks: HookRunScope | null = null,
  steerDelivery: IAiSteerDelivery | null = null,
  compaction: IAiCompactionHost | null = null,
): Promise<{ readonly run: AiAgentRun }> {
  const stored = [...(await env.uow.messages.ofTurns([turn.id]))].sort((a, b) => a.sequence - b.sequence);
  const messages = [...history, ...stored.map((each) => each.message)];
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
    steerDelivery,
    compaction,
  });
  return { run: resumedRun };
}
