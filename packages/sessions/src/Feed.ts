
import { CounterName, registerCounter } from "@agent-harness/core/Counters";
import { jsonCopy } from "@agent-harness/core/JsonCopy";
import { AiAgentEventKind } from "@agent-harness/agent/events/Kinds";
import { AiBudgetDimension } from "@agent-harness/agent/records/Context";
import { AiTurnOutcomeSchema } from "@agent-harness/agent/records/Outcome";
import { type TraceEvent, lineClass } from "./Events";
import { SessionTurnState, sessionTurnStateOf } from "./records/Turn";

export const GAP = "feed.gap";
export const END = "feed.end";

export type FeedLine = { v: number; c: string; e: Record<string, unknown> };

export function eventLine(event: TraceEvent): FeedLine {
  return { v: 1, c: lineClass(event), e: jsonCopy(event) as Record<string, unknown> };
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
  readonly maxEvents?: number;
  readonly readerEvents?: number;
  readonly keepFinished?: number;
};

export class MemoryTurnFeed implements ITurnFeed {
  private readonly max: number;
  private readonly readerCap: number;
  private readonly keep: number;
  private readonly channels = new Map<string, Channel>();
  private readonly finished = new Set<string>();
  private readonly unregister: (() => void)[] = [];

  constructor(options: MemoryTurnFeedOptions = {}) {
    this.max = options.maxEvents ?? 10_000;
    this.readerCap = options.readerEvents ?? 1_000;
    this.keep = options.keepFinished ?? 256;
    this.unregister.push(
      registerCounter(CounterName.FeedChannels, () => this.channels.size),
      registerCounter(CounterName.FeedBufferedLines, () => {
        let lines = 0;
        for (const channel of this.channels.values()) lines += channel.buffer.length;
        return lines;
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
