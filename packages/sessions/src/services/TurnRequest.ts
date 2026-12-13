/** What a turn is asked and how that is stored on it (`SessionTurn.request`); `TurnRunner.ts` re-exports it. */

import { type AiAgentConfig, AiAgentConfigSchema } from "@agent-harness/agent/records/AgentConfig";
import { type AiCaller, AiCallerSchema } from "@agent-harness/core/Caller";
import { jsonCopy } from "@agent-harness/core/JsonCopy";
import { type AiMessage, AiMessageSchema } from "@agent-harness/core/Messages";
import { workspaceTags } from "../Coding";
import { type AgentSpec, AgentSpecSchema, agentSpecDump } from "../Spec";

/**
 * What a turn was asked, stored on it (`SessionTurn.request`) so that another process can execute it: the person it is
 * for, the message, what this turn overrides, and whether the model streams.
 */
export type TurnRequest = {
  readonly caller: AiCaller;
  readonly message: string | AiMessage;
  readonly settings: AiAgentConfig | null;
  readonly instructions: string | null;
  readonly stream: boolean;
  readonly metadata: Readonly<Record<string, string>>;
  /** The client's agent for this turn (`Spec.ts`); null: the source decides. */
  readonly agent: AgentSpec | null;
  /** The client's trace: the turn's spans join it (`core/Tracing.ts`). */
  readonly traceparent: string | null;
  /** The client's own record of what it asked (its inputs): opaque, stored and returned, never read here. */
  readonly clientData: Readonly<Record<string, unknown>>;
  /** When the turn was written: its trace's `turn.appended`, and the queue's wait. */
  readonly queuedAt: Date | null;
};

/** A `TurnRequest` from the fields given (the Python `TurnRequest(...)`): the rest take their defaults. */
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

/**
 * The request as stored on the turn: sparse where it is sparse (a field left at its default is left out, so it reads back
 * as left out), the message whole.
 */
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

/** The request a turn stores (`TurnRequest.model_validate(turn.request)`). */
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

/**
 * The tags every fact a turn extracts carries, and its recall favours: a coding turn's workspace repositories
 * (`repo:owner/name`, from its agent spec's `codeSandbox`); none for any other turn. Never the model's to say.
 */
export function turnMemoryTags(request: TurnRequest): readonly string[] {
  return workspaceTags(request.agent !== null ? request.agent.codeSandbox : null);
}
