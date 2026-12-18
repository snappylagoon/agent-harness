/**
 * Following a turn: `followTurn` yields its events once each and in order, and goes on from the last one a reader saw.
 *
 * What a reader of a running turn gets comes from two places, joined by `seq` (every event of a turn has one, rising by
 * one):
 *
 * - the **feed** (`SessionEnv.feed`) holds the turn's recent events and the ones to come, in the process that runs it;
 * - the **trace** (`SessionEnv.trace`) holds all of them, but a flush behind, and is the only thing a process that does not
 *   run the turn can read.
 *
 * `followTurn` reads the feed when it has the turn, filling what the feed let go of from the trace; otherwise it reads the
 * trace, and for a turn that has not ended polls it, until the turn ends. A reader that is too slow is let go by the feed
 * and comes back from the feed and the trace where it was. `afterSeq` is how a reconnecting client says where it was: it
 * gets what came after, none of what it has. What neither has is said with a `feed.gap` marker, never skipped silently.
 * The stream ends with `feed.end`, which carries the turn's final state.
 */

import type { AiCaller } from "@agent-harness/core/Caller";
import { SessionAction } from "../Access";
import { SessionNotFound, SessionRefused } from "../Errors";
import { SessionEventKind } from "../Events";
import { END, GAP, feedLineOf, marker, seqOf } from "../Feed";
import type { FeedLine } from "../Feed";
import { SessionTurnState, sessionTurnStateSuspended, sessionTurnStateTerminal } from "../records";
import { scrubDeep } from "../secrets/Scrub";
import type { ISecretRedactor } from "../secrets/SecretStore";
import { readTrace } from "../Trace";
import { loadSession } from "./Support";
import type { SessionEnv } from "./Support";
import { AiAgentEventKind } from "@agent-harness/agent/events/Kinds";

/** How much of an event a reader gets: `full` as stored, `summary` without the bodies that are large or internal. */
export type FeedDetail = "summary" | "full";

/**
 * A line as a `summary` reader sees it (a UI, an API client): the prompt of `model.requested` (`context`), the effective
 * `settings` of `turn.prepared` and the lists and objects of `context.*` events are dropped; everything else, the
 * envelope included, is kept. `full` (and every other line) is returned as it is. Pure: the stored trace is never changed.
 */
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
  /** The last `seq` the reader has: it gets the ones after. */
  readonly afterSeq?: number;
  /** The model's stream, delta by delta. */
  readonly includeDeltas?: boolean;
  /** `summary` leaves out the prompt, the effective settings and the context bodies (`summarizeFeedLine`); `full` when left out. */
  readonly detail?: FeedDetail;
  /** How often a turn another process runs is looked at. */
  readonly pollSeconds?: number;
  /** Stops the follow (a reader that went away). */
  readonly signal?: AbortSignal;
};

/** The turn's stored events with `seq` in `(after, through]`, in order. */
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
  // the lease on the one connection ends here: the blob reads and the consumer's own pace (a `yield`) hold no transaction open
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

/** Wait `seconds`, or until `signal` aborts; the abort listener is removed when the wait ends. */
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

/** What a reader may not be shown when the screen failed on it. */
export const WITHHELD = "[withheld: the screen failed on this text]";

/**
 * A feed line as a reader sees it: the output and the error of a finished tool call go through the host's screen, when it has
 * one (the stored trace keeps them whole). A screen that throws withholds the text: a reader never gets what the screen
 * could not check. No screen, no change. With a `redactor` (the secrets seam's), every string of the line, not only a tool's
 * output, has the values it resolved replaced by `[secret:<name>]`.
 */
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
  // the checks are done: nothing below holds a transaction open while a reader waits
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
        // what the feed let go of is in the trace
        if (attached.trimmed && (first === null || first > last + 1)) {
          const through = first !== null ? first - 1 : null;
          for await (const line of stored(env, turnId, last, through, deltas)) {
            last = seqOf(line);
            yield line;
          }
          // neither has it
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
        for await (const line of attached.live()) {
          if (seqOf(line) > last) {
            last = seqOf(line);
            if (wanted(line, deltas)) {
              yield line;
            }
          }
        }
        state = attached.state;
      } finally {
        attached.close();
      }
      if (attached.lagged) {
        // let go for being slow: back from the feed and the trace where this reader was
        continue;
      }
      yield marker(END, { state, seq: last });
      return;
    }
    // this process does not run the turn: the stored trace is all there is
    const state = await env.uow.turns.stateOf(turnId);
    // a waiting turn is not running: say so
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
