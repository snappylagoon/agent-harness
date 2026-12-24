
import { CounterName, registerCounter } from "@agent-harness/core/Counters";
import { AiAgentEventKind } from "@agent-harness/agent/events/Kinds";
import { AiBudgetDimension } from "@agent-harness/agent/records/Context";
import { AiTurnOutcomeSchema } from "@agent-harness/agent/records/Outcome";
import { type TraceEvent, lineClass } from "./Events";
import { SessionTurnState, sessionTurnStateOf } from "./records/Turn";

export const GAP = "feed.gap";
export const END = "feed.end";

export type FeedLine = { v: number; c: string; e: Record<string, unknown> };

/** The line keeps the event by reference: events are immutable records and no reader changes a line. */
export function eventLine(event: TraceEvent): FeedLine {
  return { v: 1, c: lineClass(event), e: event as unknown as Record<string, unknown> };
}

export function marker(kind: string, fields: Readonly<Record<string, unknown>> = {}): FeedLine {
  return { v: 1, c: "marker", e: { kind, ...fields } };
}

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

export interface IFeedAttachment {
  readonly backlog: readonly FeedLine[];
  readonly trimmed: boolean;
  readonly state: string | null;
  readonly lagged: boolean;

  live(): AsyncIterable<FeedLine>;

  close(): void;
}

export interface ITurnFeed {
  publisher(turnId: string): (event: TraceEvent) => Promise<void>;

  end(turnId: string, state: string): void;

  attach(turnId: string): IFeedAttachment | null;
}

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

const LINE_BYTES = 512;

/** A cheap size guess: delta text length plus a constant; no JSON of the line. */
function estimateBytes(line: FeedLine): number {
  if (line.e["kind"] === AiAgentEventKind.ModelDelta) {
    const text = (line.e["delta"] as { text?: unknown } | undefined)?.text;
    return LINE_BYTES + (typeof text === "string" ? text.length : 0);
  }
  return LINE_BYTES;
}

class Reader {
  readonly cap: number;
  readonly byteCap: number;
  bytes = 0;
  items: FeedLine[] = [];
  lagged = false;
  ended = false;
  readonly wake = new Wake();

  constructor(cap: number, byteCap: number) {
    this.cap = cap;
    this.byteCap = byteCap;
  }

  push(line: FeedLine): void {
    if (this.lagged) {
      return;
    }
    const size = estimateBytes(line);
    if (this.items.length >= this.cap || this.bytes + size > this.byteCap) {
      this.lagged = true;
      this.items = [];
      this.bytes = 0;
    } else {
      this.items.push(line);
      this.bytes += size;
    }
    this.wake.notify();
  }

  take(): FeedLine | undefined {
    const line = this.items.shift();
    if (line !== undefined) {
      this.bytes = Math.max(0, this.bytes - estimateBytes(line));
    }
    return line;
  }

  finish(): void {
    this.ended = true;
    this.wake.notify();
  }
}

class Channel {
  buffer: FeedLine[] = [];
  /** Index of the oldest live line; lines before it are dropped and compacted away in batches. */
  head = 0;
  evicted = false;
  trimmed = false;
  state: string | null = null;
  readers: Reader[] = [];

  get size(): number {
    return this.buffer.length - this.head;
  }

  /** Drops the oldest line; returns false when there is none. */
  dropOldest(): boolean {
    if (this.size === 0) return false;
    this.buffer[this.head] = undefined as unknown as FeedLine;
    this.head += 1;
    this.trimmed = true;
    if (this.head >= 1024 && this.head * 2 >= this.buffer.length) {
      this.buffer = this.buffer.slice(this.head);
      this.head = 0;
    }
    return true;
  }

  lines(): FeedLine[] {
    return this.buffer.slice(this.head);
  }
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
    this.backlog = channel.lines();
    this.trimmed = channel.trimmed;
    this.state = channel.state;
  }

  get lagged(): boolean {
    return this.reader.lagged;
  }

  async *live(): AsyncIterable<FeedLine> {
    const reader = this.reader;
    while (true) {
      const next = reader.take();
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
  readonly maxEvents?: number;
  readonly readerEvents?: number;
  /** Estimated bytes one reader may hold unread before it lags (default 8 MiB). */
  readonly readerBytes?: number;
  readonly keepFinished?: number;
  /** Most channels held at once, unfinished ones included. */
  readonly maxChannels?: number;
  /** Most lines held across all channels. */
  readonly maxTotalLines?: number;
};

export class MemoryTurnFeed implements ITurnFeed {
  private readonly max: number;
  private readonly readerCap: number;
  private readonly readerByteCap: number;
  private readonly keep: number;
  private readonly maxChannels: number;
  private readonly maxTotalLines: number;
  private total = 0;
  private readonly channels = new Map<string, Channel>();
  private readonly finished = new Set<string>();
  private readonly unregister: (() => void)[] = [];

  constructor(options: MemoryTurnFeedOptions = {}) {
    this.max = options.maxEvents ?? 2_000;
    this.readerCap = options.readerEvents ?? 1_000;
    this.readerByteCap = options.readerBytes ?? 8 * 1024 * 1024;
    this.keep = options.keepFinished ?? 32;
    this.maxChannels = options.maxChannels ?? 256;
    this.maxTotalLines = options.maxTotalLines ?? 20_000;
    this.unregister.push(
      registerCounter(CounterName.FeedChannels, () => this.channels.size),
      registerCounter(CounterName.FeedBufferedLines, () => {
        return this.total;
      }),
    );
  }

  /** Stops reporting this feed on the memory line. */
  dispose(): void {
    for (const off of this.unregister.splice(0)) off();
  }

  private channel(turnId: string): Channel {
    let found = this.channels.get(turnId);
    if (found === undefined) {
      found = new Channel();
      this.channels.set(turnId, found);
      this.enforce(found);
    }
    return found;
  }

  publisher(turnId: string): (event: TraceEvent) => Promise<void> {
    const channel = this.channel(turnId);
    if (channel.state !== null) {
      channel.state = null;
      this.finished.delete(turnId);
    }
    return async (event: TraceEvent): Promise<void> => {
      if (channel.evicted) {
        return;
      }
      const line = eventLine(event);
      if (channel.size >= this.max && channel.dropOldest()) {
        this.total -= 1;
      }
      channel.buffer.push(line);
      this.total += 1;
      for (const reader of channel.readers) {
        reader.push(line);
      }
      if (this.total > this.maxTotalLines) {
        this.enforce(channel);
      }
    };
  }

  private remove(turnId: string): void {
    const channel = this.channels.get(turnId);
    if (channel === undefined) return;
    this.total -= channel.size;
    channel.evicted = true;
    channel.buffer = [];
    channel.head = 0;
    this.channels.delete(turnId);
    this.finished.delete(turnId);
  }

  /** Keeps the channel count and the line total under their caps: finished channels go first, then the oldest unfinished one nobody reads. */
  private enforce(keep: Channel): void {
    while (this.channels.size > this.maxChannels || this.total > this.maxTotalLines) {
      let victim: string | null = null;
      for (const id of this.finished) {
        if (this.channels.get(id)?.readers.length === 0) {
          victim = id;
          break;
        }
      }
      if (victim === null) {
        for (const [id, channel] of this.channels) {
          if (channel !== keep && channel.readers.length === 0) {
            victim = id;
            break;
          }
        }
      }
      if (victim === null) return;
      this.remove(victim);
    }
  }

  end(turnId: string, state: string): void {
    const channel = this.channel(turnId);
    if (channel.state === state) {
      return;
    }
    channel.state = state;
    for (const reader of channel.readers) {
      reader.finish();
    }
    this.finished.delete(turnId);
    this.finished.add(turnId);
    while (this.finished.size > this.keep) {
      const gone = this.finished.values().next().value as string;
      this.remove(gone);
    }
  }

  attach(turnId: string): IFeedAttachment | null {
    const channel = this.channels.get(turnId);
    if (channel === undefined) {
      return null;
    }
    const reader = new Reader(this.readerCap, this.readerByteCap);
    if (channel.state !== null) {
      reader.ended = true;
    }
    channel.readers.push(reader);
    return new Attachment(channel, reader);
  }
}
