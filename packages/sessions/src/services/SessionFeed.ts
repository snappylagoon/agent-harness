
import type { AiCaller } from "@agent-harness/core/Authoring";
import { SessionAction } from "../Access";
import { SessionNotFound, SessionRefused } from "../Errors";
import { SessionEventKind } from "../Events";
import { END, GAP, feedLineOf, marker, seqOf } from "../Feed";
import type { FeedLine } from "../Feed";
import { SessionTurnState, sessionTurnStateSuspended, sessionTurnStateTerminal } from "../records/Turn";
import { scrubDeep } from "../secrets/Scrub";
import type { ISecretRedactor } from "../secrets/SecretStore";
import { readTrace } from "../Trace";
import { coalesceDeltas } from "./FeedCoalesce";
import { loadSession } from "./SessionAccess";
import type { SessionEnv } from "./Support";
import { AiAgentEventKind } from "@agent-harness/agent/Authoring";

export type FeedDetail = "summary" | "full";

export function summarizeFeedLine<L extends { readonly e: Record<string, unknown> }>(line: L, detail: FeedDetail = "full"): L {
  if (detail === "full") {
    return line;
  }
  const kind = String(line.e["kind"] ?? "");
  if (kind === AiAgentEventKind.ModelRequested) {
    const { context: _context, ...rest } = line.e;
    return { ...line, e: rest };
  }
  if (kind === SessionEventKind.TurnPrepared) {
    const { settings: _settings, ...rest } = line.e;
    return { ...line, e: rest };
  }
  if (kind.startsWith("context.")) {
    const kept = Object.entries(line.e).filter(([, value]) => value === null || typeof value !== "object");
    return { ...line, e: Object.fromEntries(kept) };
  }
  return line;
}

export type FollowTurnInput = {
  readonly caller: AiCaller;
  readonly sessionId: string;
  readonly turnId: string;
  readonly afterSeq?: number;
  readonly includeDeltas?: boolean;
  readonly detail?: FeedDetail;
  readonly pollSeconds?: number;
  readonly signal?: AbortSignal;
};

async function* stored(
  env: SessionEnv,
  turnId: string,
  after: number,
  through: number | null,
  includeDeltas: boolean,
): AsyncGenerator<FeedLine, void, undefined> {
  if (env.trace === null) {
    return;
  }
  const spans = await env.uow.traces.ofTurn(turnId);
  await env.uow.commit();
  for (const span of spans) {
    for await (const line of readTrace(env.trace.store, span.blobRef, { includeDeltas })) {
      const seq = Number(line.e["seq"] ?? 0);
      if (seq > after && (through === null || seq <= through)) {
        yield { v: line.v ?? 1, c: line.c ?? "commit", e: line.e };
      }
    }
  }
}

function wanted(line: FeedLine, includeDeltas: boolean): boolean {
  return includeDeltas || line.e["kind"] !== AiAgentEventKind.ModelDelta;
}

export async function pause(seconds: number, signal: AbortSignal | undefined): Promise<void> {
  await new Promise<void>((resolve) => {
    const done = (): void => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, seconds * 1000);
    signal?.addEventListener("abort", done, { once: true });
  });
}

export const WITHHELD = "[withheld: the screen failed on this text]";

export function screenedLine(line: FeedLine, screen: ((text: string) => string) | null, redactor: ISecretRedactor | null = null): FeedLine {
  return redactor === null ? screenedTool(line, screen) : { ...line, e: scrubDeep(screenedTool(line, screen).e, redactor) };
}

function screenedTool(line: FeedLine, screen: ((text: string) => string) | null): FeedLine {
  const call = line.e["call"] as { result?: { output?: unknown } | null; error?: { message?: unknown } | null } | undefined;
  if (screen === null || line.e["kind"] !== AiAgentEventKind.ToolResult || call === undefined) {
    return line;
  }
  const hide = (text: unknown): unknown => {
    if (typeof text !== "string") {
      return text;
    }
    try {
      return screen(text);
    } catch {
      return WITHHELD;
    }
  };
  const result = call.result?.output === undefined ? call.result : { ...call.result, output: hide(call.result.output) };
  const error = call.error?.message === undefined ? call.error : { ...call.error, message: hide(call.error.message) };
  return { ...line, e: { ...line.e, call: { ...call, result, error } } };
}

export async function* followTurn(env: SessionEnv, input: FollowTurnInput): AsyncGenerator<FeedLine, void, undefined> {
  for await (const line of followRaw(env, input)) {
    yield summarizeFeedLine(screenedLine(feedLineOf(line), env.screen, env.redactor), input.detail ?? "full");
  }
}

async function* followRaw(env: SessionEnv, input: FollowTurnInput): AsyncGenerator<FeedLine, void, undefined> {
  const session = await loadSession(env, input.sessionId, input.caller, { action: SessionAction.View });
  const turn = await env.uow.turns.get(input.turnId);
  if (turn === null || turn.sessionId !== session.id) {
    throw new SessionNotFound("turn_not_found", `no turn ${input.turnId} in this session`);
  }
  const turnId = turn.id;
  await env.uow.commit();
  let last = input.afterSeq ?? 0;
  const deltas = input.includeDeltas ?? true;
  const pollSeconds = input.pollSeconds ?? 1.0;
  for (;;) {
    if (input.signal?.aborted === true) {
      return;
    }
    const attached = env.feed !== null ? env.feed.attach(turnId) : null;
    if (attached !== null) {
      let state: string | null;
      try {
        const head = attached.backlog[0];
        const first = head !== undefined ? seqOf(head) : null;
        // A channel can also start late without trimming: a turn resumed after its channel was dropped, or after a restart.
        if (first !== null ? first > last + 1 : attached.trimmed) {
          const through = first !== null ? first - 1 : null;
          for await (const line of stored(env, turnId, last, through, deltas)) {
            last = seqOf(line);
            yield line;
          }
          if (first !== null && last < first - 1) {
            yield marker(GAP, { after: last, through: first - 1 });
            last = first - 1;
          }
        }
        for (const line of attached.backlog) {
          if (seqOf(line) > last) {
            last = seqOf(line);
            if (wanted(line, deltas)) {
              yield line;
            }
          }
        }
        const fresh = async function* (): AsyncGenerator<FeedLine, void, undefined> {
          for await (const line of attached.live()) {
            if (seqOf(line) > last) {
              last = seqOf(line);
              if (wanted(line, deltas)) {
                yield line;
              }
            }
          }
        };
        // Each client stream merges the deltas of one block; the merged line carries the last seq.
        for await (const line of deltas ? coalesceDeltas(fresh(), { signal: input.signal }) : fresh()) {
          yield line;
        }
        state = attached.state;
      } finally {
        attached.close();
      }
      if (attached.lagged) {
        continue;
      }
      yield marker(END, { state, seq: last });
      return;
    }
    const state = await env.uow.turns.stateOf(turnId);
    const ended = state !== null && (sessionTurnStateTerminal(state) || sessionTurnStateSuspended(state));
    await env.uow.commit();
    for await (const line of stored(env, turnId, last, null, deltas)) {
      last = seqOf(line);
      if (wanted(line, deltas)) {
        yield line;
      }
    }
    if (ended) {
      yield marker(END, { state, seq: last });
      return;
    }
    if (env.trace === null) {
      throw new SessionRefused(
        "no_live_feed",
        "this turn is running elsewhere and this deployment keeps no trace to follow",
      );
    }
    await pause(pollSeconds, input.signal);
  }
}
