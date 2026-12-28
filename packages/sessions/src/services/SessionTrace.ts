
import type { AiCaller } from "@agent-harness/core/Authoring";
import { SessionAction } from "../Access";
import { SessionNotFound, SessionRefused } from "../Errors";
import type { SessionTurnTrace } from "../records";
import { readTrace } from "../Trace";
import type { TraceLine, TraceSettings } from "../Trace";
import { summarizeFeedLine } from "./SessionFeed";
import type { FeedDetail } from "./SessionFeed";
import { loadSession } from "./SessionAccess";
import type { SessionEnv } from "./Support";

export type GetTurnTraceInput = {
  readonly caller: AiCaller;
  readonly sessionId: string;
  readonly turnId: string;
};

export type TraceSpan = {
  readonly span: SessionTurnTrace;
  readonly parts: readonly string[];
  readonly complete: boolean;
};

export type GetTurnTraceOutput = {
  readonly turnId: string;
  readonly spans: readonly TraceSpan[];
};

async function turnIn(env: SessionEnv, sessionId: string, turnId: string, caller: AiCaller): Promise<TraceSettings> {
  const session = await loadSession(env, sessionId, caller, { action: SessionAction.View });
  const turn = await env.uow.turns.get(turnId);
  if (turn === null || turn.sessionId !== session.id) {
    throw new SessionNotFound("turn_not_found", `no turn ${turnId} in this session`);
  }
  if (env.trace === null) {
    throw new SessionRefused("trace_not_configured", "this deployment keeps no session traces");
  }
  return env.trace;
}

export async function getTurnTrace(env: SessionEnv, input: GetTurnTraceInput): Promise<GetTurnTraceOutput> {
  const trace = await turnIn(env, input.sessionId, input.turnId, input.caller);
  const spans: TraceSpan[] = [];
  for (const span of await env.uow.traces.ofTurn(input.turnId)) {
    const parts = await trace.store.list(span.blobRef);
    spans.push({ span, parts, complete: span.endedAt !== null });
  }
  return { turnId: input.turnId, spans };
}

export type StreamTurnTraceInput = {
  readonly caller: AiCaller;
  readonly sessionId: string;
  readonly turnId: string;
  readonly attempt?: number | null;
  readonly includeDeltas?: boolean;
  readonly detail?: FeedDetail;
};

export async function* streamTurnTrace(env: SessionEnv, input: StreamTurnTraceInput): AsyncGenerator<TraceLine, void, undefined> {
  yield* await openTurnTrace(env, input);
}

export async function openTurnTrace(env: SessionEnv, input: StreamTurnTraceInput): Promise<AsyncGenerator<TraceLine, void, undefined>> {
  const trace = await turnIn(env, input.sessionId, input.turnId, input.caller);
  const attempt = input.attempt ?? null;
  const spans = (await env.uow.traces.ofTurn(input.turnId)).filter((span) => attempt === null || span.attempt === attempt);
  return (async function* () {
    for (const span of spans) {
      for await (const line of readTrace(trace.store, span.blobRef, { includeDeltas: input.includeDeltas ?? true })) {
        yield summarizeFeedLine(line, input.detail ?? "full");
      }
    }
  })();
}
