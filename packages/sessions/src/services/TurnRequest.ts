
import { type AiAgentConfig, AiAgentConfigSchema } from "@agent-harness/agent/records/AgentConfig";
import { type AiCaller, AiCallerSchema } from "@agent-harness/core/Authoring";
import { jsonCopy } from "@agent-harness/core/JsonCopy";
import { type AiMessage, AiMessageSchema } from "@agent-harness/core/Authoring";
import { workspaceTags } from "../Coding";
import { type AgentSpec, AgentSpecSchema, agentSpecDump } from "../Spec";

export type TurnRequest = {
  readonly caller: AiCaller;
  readonly message: string | AiMessage;
  readonly settings: AiAgentConfig | null;
  readonly instructions: string | null;
  readonly stream: boolean;
  readonly metadata: Readonly<Record<string, string>>;
  readonly agent: AgentSpec | null;
  readonly traceparent: string | null;
  readonly clientData: Readonly<Record<string, unknown>>;
  readonly queuedAt: Date | null;
};

export function newTurnRequest(
  init: Pick<TurnRequest, "caller" | "message"> & Partial<TurnRequest>,
): TurnRequest {
  return {
    settings: null,
    instructions: null,
    stream: true,
    metadata: {},
    agent: null,
    traceparent: null,
    clientData: {},
    queuedAt: null,
    ...init,
  };
}

export function turnRequestStored(request: TurnRequest): Record<string, unknown> {
  const stored: Record<string, unknown> = { caller: jsonCopy(request.caller), message: jsonCopy(request.message) };
  if (request.settings !== null) {
    stored["settings"] = jsonCopy(request.settings);
  }
  if (request.instructions !== null) {
    stored["instructions"] = request.instructions;
  }
  stored["stream"] = request.stream;
  stored["metadata"] = { ...request.metadata };
  if (request.agent !== null) {
    stored["agent"] = agentSpecDump(request.agent);
  }
  if (request.traceparent !== null) {
    stored["traceparent"] = request.traceparent;
  }
  if (Object.keys(request.clientData).length > 0) {
    stored["clientData"] = jsonCopy(request.clientData);
  }
  if (request.queuedAt !== null) {
    stored["queuedAt"] = request.queuedAt;
  }
  return stored;
}

export function turnRequestOf(stored: Readonly<Record<string, unknown>>): TurnRequest {
  const message = stored["message"];
  const settings = stored["settings"];
  const agent = stored["agent"];
  const queued = stored["queuedAt"];
  return newTurnRequest({
    caller: AiCallerSchema.parse(stored["caller"]),
    message: typeof message === "string" ? message : AiMessageSchema.parse(message),
    settings: settings === undefined || settings === null ? null : AiAgentConfigSchema.parse(settings),
    instructions: typeof stored["instructions"] === "string" ? stored["instructions"] : null,
    stream: typeof stored["stream"] === "boolean" ? stored["stream"] : true,
    metadata: { ...((stored["metadata"] as Record<string, string> | undefined) ?? {}) },
    agent: agent === undefined || agent === null ? null : AgentSpecSchema.parse(agent),
    traceparent: typeof stored["traceparent"] === "string" ? stored["traceparent"] : null,
    clientData: { ...((stored["clientData"] as Record<string, unknown> | undefined) ?? {}) },
    queuedAt: queued instanceof Date ? queued : typeof queued === "string" ? new Date(queued) : null,
  });
}

export function turnMemoryTags(request: TurnRequest): readonly string[] {
  return workspaceTags(request.agent !== null ? request.agent.codeSandbox : null);
}
