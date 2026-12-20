/**
 * The attention stamps of the host (`sessions.attention`, docs/AGENT_SESSIONS.md "Attention tiers"): the tier of each session, kept in
 * memory (no table, nothing to migrate). A live bus event updates the facts of a session and confirms it (`restored` false). A
 * session with no entry is seeded from storage with `restored` true, so a host that just started does not claim a turn is live.
 *
 * Event -> transition (one table; the tier is always `attentionTier` of the facts, never set by hand):
 *
 *   turn.started    turnState = event state (running), endedAt = null, pendingApprovals = 0, activity = event time
 *   turn.waiting    turnState = event state (awaiting_approval | awaiting_input), activity = event time
 *   turn.ended      turnState = event state (final_answer, exhausted, ...), endedAt = event time, activity = event time
 *   turn.failed     turnState = failed, endedAt = event time, activity = event time
 *   turn.cancelled  turnState = canceled, endedAt = event time, activity = event time
 *   approval.asked  pendingApprovals + 1, activity = event time
 *   approval.settled pendingApprovals - 1 (never below 0), activity = event time
 *   session.updated activity = event time (closed or active)
 *   session.deleted the entry is dropped
 *
 * A turn event of a session with no entry makes a live entry; the other events of a session with no entry are ignored (the storage
 * seed at the next read is the truth). A seen marker is the viewer's, so `viewedAt` is read from storage at each read, not kept.
 * The stamp of an unchanged tier is not rewritten within `ATTENTION_STAMP_MIN_SECONDS` (`stampNext`).
 */

import { EventType } from "@agent-harness/event-bus";
import type { Bus, BusEvent } from "@agent-harness/event-bus";
import { AttentionTier, WireTurnState, attentionTier, stampNext } from "@agent-harness/core";
import type { AttentionSeed } from "@agent-harness/sessions/services";

type Stamp = ReturnType<typeof stampNext>;

type Entry = {
  turnState: WireTurnState | null;
  pendingApprovals: number;
  endedAt: Date | null;
  lastActivityAt: Date;
  restored: boolean;
  stamp: Stamp;
};

/** One row of `sessions.attention`. */
export type AttentionItem = {
  readonly sessionId: string;
  readonly tier: AttentionTier;
  readonly stampedAt: Date;
  readonly lastActivityAt: Date;
  readonly restored: boolean;
};

const str = (value: unknown): string => (typeof value === "string" ? value : "");

const TURN_EVENTS: ReadonlySet<string> = new Set([EventType.TurnStarted, EventType.TurnEnded, EventType.TurnFailed, EventType.TurnCancelled, EventType.TurnWaiting, EventType.SessionQuestionAsked, EventType.SessionApprovalAsked]);

type Transition = (entry: Entry, state: WireTurnState, at: Date) => void;

const ended: Transition = (entry, state, at) => {
  entry.turnState = state;
  entry.endedAt = at;
};
const waiting: Transition = (entry, state) => { entry.turnState = state; };

/** The change one event makes to an entry. An event with no row (a session update) changes only the activity time. */
const ON_EVENT: Readonly<Record<string, Transition>> = {
  [EventType.TurnStarted]: (entry, state) => {
    entry.turnState = state;
    entry.endedAt = null;
    entry.pendingApprovals = 0;
  },
  [EventType.TurnWaiting]: waiting,
  [EventType.SessionQuestionAsked]: waiting,
  [EventType.SessionApprovalAsked]: waiting,
  [EventType.TurnEnded]: ended,
  [EventType.TurnFailed]: ended,
  [EventType.TurnCancelled]: ended,
  [EventType.ApprovalAsked]: (entry) => {
    entry.pendingApprovals += 1;
  },
  [EventType.ApprovalSettled]: (entry) => {
    entry.pendingApprovals = Math.max(0, entry.pendingApprovals - 1);
  },
};

/** The topics the stamper follows. */
export const ATTENTION_TOPICS: readonly string[] = [
  EventType.TurnStarted,
  EventType.TurnEnded,
  EventType.TurnFailed,
  EventType.TurnCancelled,
  EventType.TurnWaiting,
  EventType.SessionQuestionAsked,
  EventType.SessionApprovalAsked,
  EventType.ApprovalAsked,
  EventType.ApprovalSettled,
  EventType.SessionUpdated,
  EventType.SessionDeleted,
];

export class AttentionStamps {
  private readonly entries = new Map<string, Entry>();

  constructor(private readonly clock: () => Date = () => new Date()) {}

  /** Forget everything (the storage was replaced). */
  clear(): void {
    this.entries.clear();
  }

  has(sessionId: string): boolean {
    return this.entries.has(sessionId);
  }

  onEvent(event: BusEvent): void {
    const sessionId = str(event.data["session_id"]) || (event.subject ?? "");
    if (sessionId === "" || !ATTENTION_TOPICS.includes(event.type)) {
      return;
    }
    if (event.type === EventType.SessionDeleted) {
      this.entries.delete(sessionId);
      return;
    }
    const at = new Date(event.time);
    let entry = this.entries.get(sessionId);
    if (entry === undefined) {
      if (!TURN_EVENTS.has(event.type)) {
        return;
      }
      entry = { turnState: null, pendingApprovals: 0, endedAt: null, lastActivityAt: at, restored: false, stamp: { tier: AttentionTier.Idle, stampedAt: at } };
      this.entries.set(sessionId, entry);
    }
    const state = str(event.data["state"]) as WireTurnState;
    ON_EVENT[event.type]?.(entry, state, at);
    entry.lastActivityAt = at;
    entry.restored = false;
    this.restamp(entry, null, at);
  }

  /**
   * The items of `sessionIds` as of now. `load` reads the storage facts of all of them in one batch: they seed the sessions with no
   * entry, and give every session the caller's `viewedAt`. A session `load` does not return is left out.
   */
  async read(sessionIds: readonly string[], load: (ids: readonly string[]) => Promise<ReadonlyMap<string, AttentionSeed>>): Promise<readonly AttentionItem[]> {
    const seeds = await load(sessionIds);
    const now = this.clock();
    const items: AttentionItem[] = [];
    for (const id of sessionIds) {
      const seed = seeds.get(id);
      if (seed === undefined) {
        continue;
      }
      let entry = this.entries.get(id);
      if (entry === undefined) {
        entry = { ...seed, restored: true, stamp: { tier: AttentionTier.Idle, stampedAt: now } };
        this.entries.set(id, entry);
        entry.stamp = stampNext(null, this.tierOf(entry, seed.viewedAt, now), now);
      }
      const stamp = this.restamp(entry, seed.viewedAt, now);
      items.push({ sessionId: id, tier: stamp.tier, stampedAt: stamp.stampedAt as Date, lastActivityAt: entry.lastActivityAt, restored: entry.restored });
    }
    return items;
  }

  private tierOf(entry: Entry, viewedAt: Date | null, now: Date): AttentionTier {
    return attentionTier({ turnState: entry.turnState, pendingApprovals: entry.pendingApprovals, endedAt: entry.endedAt, viewedAt, lastActivityAt: entry.lastActivityAt, restored: entry.restored, now });
  }

  private restamp(entry: Entry, viewedAt: Date | null, now: Date): Stamp {
    entry.stamp = stampNext(entry.stamp, this.tierOf(entry, viewedAt, now), now);
    return entry.stamp;
  }
}

/** Follows the live events of `bus` into `stamps`; returns the stop. A gap needs nothing: the storage seed is read for a session with no entry, and a live entry is only ever newer. */
export function followAttention(stamps: AttentionStamps, bus: Bus): () => Promise<void> {
  const stop = new AbortController();
  const done = (async () => {
    for await (const item of bus.subscribe([...ATTENTION_TOPICS], { signal: stop.signal })) {
      if (!("kind" in item && item.kind === "gap")) {
        stamps.onEvent(item as BusEvent);
      }
    }
  })().catch(() => undefined);
  return async () => {
    stop.abort();
    await done;
  };
}
