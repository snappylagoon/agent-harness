import { AiAgentEventKind } from "@agent-harness/agent/Authoring";
import type { FeedLine } from "../Feed";

/** A client stream merges the deltas of one block that arrive within this window into one line. */
export const COALESCE_MS = 50;
const COALESCE_MAX_CHARS = 4096;

export type CoalesceOptions = {
  readonly ms?: number;
  readonly maxChars?: number;
  readonly signal?: AbortSignal;
};

type Piece = { readonly messageId: unknown; readonly kind: string; readonly index: unknown; readonly phase: unknown; readonly text: string };

/** The plain text piece of a model.delta line, or null for any other line (signature or redacted data stay alone). */
function pieceOf(line: FeedLine): Piece | null {
  if (line.e["kind"] !== AiAgentEventKind.ModelDelta) {
    return null;
  }
  const delta = line.e["delta"];
  if (typeof delta !== "object" || delta === null) {
    return null;
  }
  const d = delta as Record<string, unknown>;
  const kind = d["kind"];
  if ((kind !== "text" && kind !== "reasoning") || typeof d["text"] !== "string") {
    return null;
  }
  if (Object.keys(d).some((key) => key !== "kind" && key !== "text" && key !== "index" && key !== "phase")) {
    return null;
  }
  return { messageId: line.e["messageId"], kind, index: d["index"], phase: d["phase"], text: d["text"] };
}

/** Commentary and final answer are different phases of a block: they stay separate lines so the phase boundary is kept. */
function sameBlock(a: Piece, b: Piece): boolean {
  return a.messageId === b.messageId && a.kind === b.kind && a.index === b.index && a.phase === b.phase;
}

type Pending = { last: FeedLine; piece: Piece; text: string; since: number };

function merged(pending: Pending): FeedLine {
  const delta = { ...(pending.last.e["delta"] as Record<string, unknown>), text: pending.text };
  return { ...pending.last, e: { ...pending.last.e, delta } };
}

const TIMEOUT = Symbol("timeout");

/**
 * Merge consecutive plain deltas of one block into one line that carries the last seq.
 * Other lines pass through in order. A pending line leaves after `ms` even when the source is idle.
 */
export async function* coalesceDeltas(
  lines: AsyncIterable<FeedLine>,
  options: CoalesceOptions = {},
): AsyncGenerator<FeedLine, void, undefined> {
  const ms = options.ms ?? COALESCE_MS;
  const maxChars = options.maxChars ?? COALESCE_MAX_CHARS;
  const source = lines[Symbol.asyncIterator]();
  let pending: Pending | null = null;
  let next: Promise<IteratorResult<FeedLine>> | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let done = false;
  try {
    for (;;) {
      if (options.signal?.aborted === true) {
        return;
      }
      next ??= source.next();
      let result: IteratorResult<FeedLine> | typeof TIMEOUT;
      if (pending === null) {
        result = await next;
      } else {
        const wait = Math.max(0, pending.since + ms - Date.now());
        result = await Promise.race([
          next,
          new Promise<typeof TIMEOUT>((resolve) => {
            timer = setTimeout(() => resolve(TIMEOUT), wait);
          }),
        ]);
        clearTimeout(timer ?? undefined);
        timer = null;
      }
      if (result === TIMEOUT) {
        const out = merged(pending as unknown as Pending);
        pending = null;
        yield out;
        continue;
      }
      next = null;
      if (result.done === true) {
        done = true;
        if (pending !== null) {
          const out = merged(pending);
          pending = null;
          yield out;
        }
        return;
      }
      const line = result.value;
      const piece = pieceOf(line);
      if (piece === null) {
        if (pending !== null) {
          const out = merged(pending);
          pending = null;
          yield out;
        }
        yield line;
        continue;
      }
      if (pending !== null && !sameBlock(pending.piece, piece)) {
        const out = merged(pending);
        pending = null;
        yield out;
      }
      if (pending === null) {
        pending = { last: line, piece, text: piece.text, since: Date.now() };
      } else {
        pending.last = line;
        pending.text += piece.text;
      }
      if (pending.text.length >= maxChars) {
        const out = merged(pending);
        pending = null;
        yield out;
      }
    }
  } finally {
    if (timer !== null) {
      clearTimeout(timer);
    }
    if (!done) {
      // Drop the in-flight next() quietly and close the source.
      next?.catch(() => undefined);
      await source.return?.(undefined)?.catch?.(() => undefined);
    }
  }
}
