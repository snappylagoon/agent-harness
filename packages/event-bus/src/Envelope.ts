import { newEventId } from "./EventId";
export type BusEvent = {
  seq: number;
  id: string;
  type: string;
  source: string;
  subject: string | null;
  time: string;
  data: Record<string, unknown>;
};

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
