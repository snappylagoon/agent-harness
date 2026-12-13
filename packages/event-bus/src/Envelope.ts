import { newEventId } from "./EventId";
/**
 * The event envelope. `BusEvent` is the camelCase TypeScript record, `BusEventWire` the snake_case wire object
 * (AGENTS.md naming rule). Every field is one word today, so both have the same keys, but the mapping is explicit
 * so a later multi-word field cannot leak the wrong spelling.
 */
export type BusEvent = {
  /** Assigned by the log, starting at 1. 0 before the event is stored. */
  seq: number;
  /** Unique, for de-duplication by consumers. */
  id: string;
  /** Dotted, lower snake_case words: "session.turn.ended". */
  type: string;
  /** Who published: "host", "plugin:<id>", "webhook:<subscription>". */
  source: string;
  /** The ordering key: a session id, a job id, an approval id. */
  subject: string | null;
  /** ISO 8601, UTC. */
  time: string;
  /** Ids and small state only, never message text, tool output or secrets. */
  data: Record<string, unknown>;
};

/** What a publisher passes: the log assigns `seq`; `id` and `time` default. */
export type NewEvent = Omit<BusEvent, "seq" | "id" | "time"> & {
  id?: string;
  time?: string;
};

export type BusEventWire = {
  seq: number;
  id: string;
  type: string;
  source: string;
  subject: string | null;
  time: string;
  data: Record<string, unknown>;
};

/**
 * A cursor older than the retention floor. The reader must resync from a snapshot and continue from `head`.
 * `floor` is the lowest seq a reader can still get; `head` is the highest seq stored.
 */
export type BusGap = {
  kind: "gap";
  floor: number;
  head: number;
};

export type BusGapWire = {
  kind: "gap";
  floor: number;
  head: number;
};

export function isBusGap(value: unknown): value is BusGap {
  return typeof value === "object" && value !== null && (value as { kind?: unknown }).kind === "gap";
}

/** Fills the defaults of a `NewEvent` and stamps the seq. */
export function completeEvent(event: NewEvent, seq: number, nowMs: number): BusEvent {
  return {
    seq,
    id: event.id ?? newEventId(),
    type: event.type,
    source: event.source,
    subject: event.subject,
    time: event.time ?? new Date(nowMs).toISOString(),
    data: event.data,
  };
}

export function toWire(event: BusEvent): BusEventWire {
  return {
    seq: event.seq,
    id: event.id,
    type: event.type,
    source: event.source,
    subject: event.subject,
    time: event.time,
    data: event.data,
  };
}

export function fromWire(wire: BusEventWire): BusEvent {
  return {
    seq: wire.seq,
    id: wire.id,
    type: wire.type,
    source: wire.source,
    subject: wire.subject,
    time: wire.time,
    data: wire.data,
  };
}

export function gapToWire(gap: BusGap): BusGapWire {
  return { kind: gap.kind, floor: gap.floor, head: gap.head };
}

export function gapFromWire(wire: BusGapWire): BusGap {
  return { kind: wire.kind, floor: wire.floor, head: wire.head };
}
