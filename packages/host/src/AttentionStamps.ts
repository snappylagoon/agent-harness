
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
      } else {
        if (seed.turnState !== null) {
          entry.turnState = seed.turnState;
          entry.pendingApprovals = seed.pendingApprovals;
          entry.endedAt = seed.endedAt;
        }
        if (seed.lastActivityAt.getTime() > entry.lastActivityAt.getTime()) {
          entry.lastActivityAt = seed.lastActivityAt;
        }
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
