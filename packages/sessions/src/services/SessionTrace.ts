/**
 * Reading a turn's trace: `getTurnTrace` (what there is and whether it is complete) and `streamTurnTrace` (the lines).
 *
 * The trace is the full event log of a turn, kept in a trace store outside the database (`Trace.ts`); the database holds
 * only its manifest, one `SessionTurnTrace` row for each span. Reading checks the session is the caller's, as every read
 * does, and that the turn is in it. With no store configured there is no trace to read.
 *
 * `complete` says whether the span was closed by the process that wrote it. A span still open after its turn ended is a
 * process that did not get to say so (it was killed): the parts it flushed are all there, and the events of its last
 * `flushSeconds` are not.
 */

import type { AiCaller } from "@agent-harness/core/Caller";
import { SessionAction } from "../Access";
import { SessionNotFound, SessionRefused } from "../Errors";
import type { SessionTurnTrace } from "../records";
import { readTrace } from "../Trace";
import type { TraceLine, TraceSettings } from "../Trace";
import { summarizeFeedLine } from "./SessionFeed";
import type { FeedDetail } from "./SessionFeed";
import { loadSession } from "./Support";
import type { SessionEnv } from "./Support";

export type GetTurnTraceInput = {
  readonly caller: AiCaller;
  readonly sessionId: string;
  readonly turnId: string;
};

export type TraceSpan = {
  readonly span: SessionTurnTrace;
  /** The keys, in the order a reader takes them. */
  readonly parts: readonly string[];
  /** The writer closed the span. */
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
  /** One span; every span of the turn when left out. */
  readonly attempt?: number | null;
  /** The model's stream, delta by delta: the voluminous part. */
  readonly includeDeltas?: boolean;
  /** `summary` leaves out the prompt, the effective settings and the context bodies (`summarizeFeedLine`); `full` when left out. */
  readonly detail?: FeedDetail;
};

/** The lines of the turn's trace in `seq` order: `{ v: 1, c: "commit" | "observe" | "marker", e: event }`. */
export async function* streamTurnTrace(env: SessionEnv, input: StreamTurnTraceInput): AsyncGenerator<TraceLine, void, undefined> {
  yield* await openTurnTrace(env, input);
}

/** Resolve access and span rows now; the returned iterator reads only blobs, so its caller can settle the database first. */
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
