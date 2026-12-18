/**
 * The live feed of a turn: any client reads the events of a running turn, and a client that reconnects goes on from where it
 * was.
 *
 * Only the request that started a turn sees its stream (`generate` yields it). A second window on the same session, a
 * reconnect after a dropped connection, and a client that looks at a turn another process is running need the same events
 * from somewhere that is not the request. That is an `ITurnFeed`:
 *
 * - the runner **publishes** every event of the turn to it, as the trace writer receives them (`publisher`), and says when
 *   the turn ended (`end`). Publishing never waits: a reader cannot slow the turn;
 * - a reader **attaches** (`attach`) and gets what the feed holds of the turn so far plus what comes next. What it holds is
 *   bounded, so what an old reader missed may be only in the trace: `followTurn` (`services/SessionFeed.ts`) joins the two,
 *   by `seq`, and yields each event once and in order.
 *
 * `MemoryTurnFeed` is the in-process feed: it serves readers in the process that runs the turn. A reader in another process
 * is served from the stored trace (polled), and a broker behind this same port later makes it live across processes.
 *
 * Every line is a trace line: `{"v": 1, "c": "commit" | "observe" | "session" | "marker", "e": {...event...}}`, so a client
 * reads what it reads live and what it reads from the trace the same way. The feed adds two markers: `feed.gap` (events the
 * feed and the trace both lost, with `after` and `through`) and `feed.end` (the turn ended, with its `state` and the last
 * `seq`).
 *
 * A marker repeats the last `seq` by design (the SDK contract: a resume cursor never moves past the last event). A reader
 * must apply `feed.end` even when its `seq` equals the last `seq` it saw.
 *
 * The loop's `turn.ended` carries an engine outcome word (`AiTurnOutcome`). `feedLineOf` rewrites it to the turn state word
 * (`SessionTurnState`, the words of `TURN_STATES`), so a client reads one word list, live and from the stored trace. The
 * time limit is told by `exhaustedBy` (`AiBudgetDimension.Seconds`) and maps to `timed_out`. The trace on disk is not changed.
 */

import { jsonCopy } from "@agent-harness/core/JsonCopy";
import { AiAgentEventKind } from "@agent-harness/agent/events/Kinds";
import { AiBudgetDimension } from "@agent-harness/agent/records/Context";
import { AiTurnOutcomeSchema } from "@agent-harness/agent/records/Outcome";
import { type TraceEvent, lineClass } from "./Events";
import { SessionTurnState, sessionTurnStateOf } from "./records/Turn";

export const GAP = "feed.gap";
export const END = "feed.end";

export type FeedLine = { v: number; c: string; e: Record<string, unknown> };

/** The event as a trace line: the shape a reader sees live and in the stored trace alike. */
export function eventLine(event: TraceEvent): FeedLine {
  return { v: 1, c: lineClass(event), e: jsonCopy(event) as Record<string, unknown> };
}

export function marker(kind: string, fields: Readonly<Record<string, unknown>> = {}): FeedLine {
  return { v: 1, c: "marker", e: { kind, ...fields } };
}

/**
 * The line a client sees: a `turn.ended` with an engine outcome word gets the turn state word instead. Any other line, and
 * a state that is not an outcome word (already a turn state, or unknown), is returned as it is.
 */
export function feedLineOf(line: FeedLine): FeedLine {
  if (line.e["kind"] !== AiAgentEventKind.TurnEnded) {
    return line;
  }
  const outcome = AiTurnOutcomeSchema.safeParse(line.e["state"]);
  if (!outcome.success) {
    return line;
  }
  const state = line.e["exhaustedBy"] === AiBudgetDimension.Seconds ? SessionTurnState.TimedOut : sessionTurnStateOf(outcome.data);
  return { ...line, e: { ...line.e, state } };
}

export function seqOf(line: FeedLine): number {
  return Number(line.e["seq"] ?? 0);
}

/**
 * One reader's view of one turn in a feed: what is held now, then what comes next, until the turn ends or the reader fell
 * too far behind (then `lagged`: attach again from the last `seq` read, which nothing is lost to).
 */
export interface IFeedAttachment {
  /** What the feed holds of the turn, oldest first. */
  readonly backlog: readonly FeedLine[];
  /** The feed let go of older events: the backlog may not start at the turn's first. */
  readonly trimmed: boolean;
  /** The turn's end state when it has ended. */
  readonly state: string | null;
  readonly lagged: boolean;

  /** The events published after the backlog, as they come; stops when the turn ends or the reader lagged. */
  live(): AsyncIterable<FeedLine>;

  close(): void;
}

export interface ITurnFeed {
  /** The sink the runner gives the loop's run: every event goes to the feed's readers. Never waits on a reader. */
  publisher(turnId: string): (event: TraceEvent) => Promise<void>;

  /** The turn ended in `state`: readers are told, and the feed keeps the turn for a while for those that come late. */
  end(turnId: string, state: string): void;

  /** A reader of the turn, or null when this feed has not seen it (another process runs it, or it is long over). */
  attach(turnId: string): IFeedAttachment | null;
}

/** A single-waiter wake-up: `notify` before or after a `wait` makes the wait return once. */
class Wake {
  private pending = false;
  private waiter: (() => void) | null = null;

  notify(): void {
    if (this.waiter !== null) {
      const resolve = this.waiter;
      this.waiter = null;
      resolve();
    } else {
      this.pending = true;
    }
  }

  async wait(): Promise<void> {
    if (this.pending) {
      this.pending = false;
      return;
    }
    await new Promise<void>((resolve) => {
      this.waiter = resolve;
    });
  }
}

class Reader {
  readonly cap: number;
  items: FeedLine[] = [];
  lagged = false;
  ended = false;
  readonly wake = new Wake();

  constructor(cap: number) {
    this.cap = cap;
  }

  push(line: FeedLine): void {
    if (this.lagged) {
      return;
    }
    if (this.items.length >= this.cap) {
      // This reader is not keeping up: it is let go, and it comes back from the feed.
      this.lagged = true;
      this.items = [];
    } else {
      this.items.push(line);
    }
    this.wake.notify();
  }

  finish(): void {
    this.ended = true;
    this.wake.notify();
  }
}

class Channel {
  buffer: FeedLine[] = [];
  trimmed = false;
  state: string | null = null;
  readers: Reader[] = [];
}

class Attachment implements IFeedAttachment {
  readonly backlog: readonly FeedLine[];
  readonly trimmed: boolean;
  state: string | null;

  private readonly channel: Channel;
  private readonly reader: Reader;

  constructor(channel: Channel, reader: Reader) {
    this.channel = channel;
    this.reader = reader;
    this.backlog = [...channel.buffer];
    this.trimmed = channel.trimmed;
    this.state = channel.state;
  }

  get lagged(): boolean {
    return this.reader.lagged;
  }

  async *live(): AsyncIterable<FeedLine> {
    const reader = this.reader;
    while (true) {
      const next = reader.items.shift();
      if (next !== undefined) {
        yield next;
      } else if (reader.lagged || reader.ended) {
        this.state = this.channel.state;
        return;
      } else {
        await reader.wake.wait();
      }
    }
  }

  close(): void {
    const index = this.channel.readers.indexOf(this.reader);
    if (index >= 0) {
      this.channel.readers.splice(index, 1);
    }
  }
}

export type MemoryTurnFeedOptions = {
  /** The most held for a turn (older events are in the trace). */
  readonly maxEvents?: number;
  /** The most a reader may be behind before it is let go. */
  readonly readerEvents?: number;
  /** How many ended turns are kept for readers that come late. */
  readonly keepFinished?: number;
};

/** The feed of one process: a bounded buffer of each turn's lines and the readers attached to it. */
export class MemoryTurnFeed implements ITurnFeed {
  private readonly max: number;
  private readonly readerCap: number;
  private readonly keep: number;
  private readonly channels = new Map<string, Channel>();
  // A Set keeps insertion order: the oldest ended turn is the first.
  private readonly finished = new Set<string>();

  constructor(options: MemoryTurnFeedOptions = {}) {
    this.max = options.maxEvents ?? 10_000;
    this.readerCap = options.readerEvents ?? 1_000;
    this.keep = options.keepFinished ?? 256;
  }

  private channel(turnId: string): Channel {
    let found = this.channels.get(turnId);
    if (found === undefined) {
      found = new Channel();
      this.channels.set(turnId, found);
    }
    return found;
  }

  publisher(turnId: string): (event: TraceEvent) => Promise<void> {
    const channel = this.channel(turnId);
    if (channel.state !== null) {
      // A turn that suspended is running again: its feed is open, and goes on from its last seq.
      channel.state = null;
      this.finished.delete(turnId);
    }
    return async (event: TraceEvent): Promise<void> => {
      const line = eventLine(event);
      if (channel.buffer.length >= this.max) {
        channel.buffer.shift();
        channel.trimmed = true;
      }
      channel.buffer.push(line);
      for (const reader of channel.readers) {
        reader.push(line);
      }
    };
  }

  end(turnId: string, state: string): void {
    const channel = this.channel(turnId);
    if (channel.state === state) {
      // Said already.
      return;
    }
    // A turn that suspended and was then canceled ends again: the latest word stands.
    channel.state = state;
    for (const reader of channel.readers) {
      reader.finish();
    }
    this.finished.delete(turnId);
    this.finished.add(turnId);
    while (this.finished.size > this.keep) {
      const gone = this.finished.values().next().value as string;
      this.finished.delete(gone);
      this.channels.delete(gone);
    }
  }

  attach(turnId: string): IFeedAttachment | null {
    const channel = this.channels.get(turnId);
    if (channel === undefined) {
      return null;
    }
    const reader = new Reader(this.readerCap);
    if (channel.state !== null) {
      reader.ended = true;
    }
    channel.readers.push(reader);
    return new Attachment(channel, reader);
  }
}
