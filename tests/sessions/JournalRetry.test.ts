import { describe, expect, test } from "bun:test";

import { AiMessageAppendedEvent } from "@agent-harness/agent/events/Kinds";
import type { AiAgentEvent } from "@agent-harness/agent/events/Kinds";
import { AiRole, aiMessageFromText } from "@agent-harness/core/Messages";
import { LeaseTimeoutError } from "@agent-harness/storage/orm/mikro/Unit";
import { SessionJournal, newJournalPolicy } from "@agent-harness/sessions/Journal";
import { JOURNAL_BUSY_WAIT_MS, journalRetryPolicy, nextBusyDelay } from "@agent-harness/sessions/JournalRetry";
import { newSession, newSessionTurn, type SessionTurn } from "@agent-harness/sessions/records/index";
import type { ISessionUnitOfWork } from "@agent-harness/sessions/repositories/index";

const at = new Date(Date.UTC(2026, 0, 1, 12, 0, 0));

/** A unit whose first `busy` commits throw a lease timeout. */
class BusyUnit {
  commits = 0;
  rollbacks = 0;
  readonly marks = new Set<string>();
  readonly written: string[] = [];
  private pending: string[] = [];
  private pendingRows: string[] = [];
  private tries = 0;

  constructor(private readonly busy: number) {}

  readonly events = {
    applied: async (turnId: string, seq: number): Promise<boolean> => this.marks.has(`${turnId}:${seq}`),
    mark: async (turnId: string, seq: number): Promise<void> => void this.pending.push(`${turnId}:${seq}`),
  };
  readonly turns = { touch: async (): Promise<boolean> => true };
  readonly messages = { count: async (): Promise<number> => 0, append: async (row: { id: string }): Promise<void> => void this.pendingRows.push(row.id) };

  async commit(): Promise<void> {
    this.tries += 1;
    if (this.tries <= this.busy) throw new LeaseTimeoutError("waiter", 5000, "holder", 4000);
    this.commits += 1;
    for (const mark of this.pending) this.marks.add(mark);
    this.written.push(...this.pendingRows);
    this.pending = [];
    this.pendingRows = [];
  }

  async rollback(): Promise<void> {
    this.rollbacks += 1;
    this.pending = [];
    this.pendingRows = [];
  }

  leaseTimeout(error: unknown): boolean {
    return error instanceof LeaseTimeoutError;
  }
}

function setup(busy: number, options: { readonly busyWaitMs: number; readonly signal?: AbortSignal }, turn?: SessionTurn) {
  const unit = new BusyUnit(busy);
  const session = newSession({ agentRef: "a", sessionType: "chat", ownerId: "alice" });
  const made = turn ?? newSessionTurn({ sessionId: session.id, originTimelineId: "t", depth: 0 });
  const journal = new SessionJournal(unit as unknown as ISessionUnitOfWork, session, made, newJournalPolicy(), {
    flushMs: 60_000,
    busyBackoffMs: 1,
    ...options,
  });
  return { unit, journal, turn: made };
}

function messageEvent(turnId: string, seq: number): AiAgentEvent {
  return AiMessageAppendedEvent.schema.parse({
    id: `${turnId}:${seq}`, agentId: "agent", turnId, seq, at,
    message: aiMessageFromText(AiRole.USER, "hello", { id: `m${seq}` }), index: 0, producedBy: "request",
  });
}

describe("a busy database delays the journal", () => {
  test("a flush retries and writes the events once when the lease frees", async () => {
    const { unit, journal, turn } = setup(3, { busyWaitMs: 5_000 });
    await journal.commit(messageEvent(turn.id, 1));
    await journal.flush();
    expect([unit.commits, unit.rollbacks, unit.written.length]).toEqual([1, 3, 1]);
    await journal.flush();
    expect(unit.commits).toBe(1);
  });

  test("a flush that waited is not a failed journal: the next event is accepted", async () => {
    const { unit, journal, turn } = setup(1, { busyWaitMs: 5_000 });
    await journal.commit(messageEvent(turn.id, 1));
    await journal.flush();
    await journal.commit(messageEvent(turn.id, 2));
    await journal.flush();
    expect(unit.commits).toBe(2);
  });

  test("when the bound is spent the flush rethrows the lease timeout and the journal stays failed", async () => {
    const { unit, journal, turn } = setup(1_000_000, { busyWaitMs: 30 });
    await journal.commit(messageEvent(turn.id, 1));
    const error = await journal.flush().then(() => null, (thrown: unknown) => thrown);
    expect(error).toBeInstanceOf(LeaseTimeoutError);
    expect(unit.commits).toBe(0);
    expect(await journal.flush().then(() => null, (thrown: unknown) => thrown)).toBe(error);
  });

  test("a cancelled turn stops the wait at once", async () => {
    const controller = new AbortController();
    const { journal, turn } = setup(1_000_000, { busyWaitMs: 60_000, signal: controller.signal });
    await journal.commit(messageEvent(turn.id, 1));
    setTimeout(() => controller.abort(), 20);
    const started = performance.now();
    const error = await journal.flush().then(() => null, (thrown: unknown) => thrown);
    expect(error).toBeInstanceOf(LeaseTimeoutError);
    expect(performance.now() - started).toBeLessThan(2_000);
  });
});

describe("the retry policy", () => {
  test.each([
    [0, 0, 250],
    [1, 250, 500],
    [3, 1_750, 2_000],
    [6, 10_000, 5_000],
    [20, 119_000, 1_000],
    [20, JOURNAL_BUSY_WAIT_MS, null],
  ])("attempt %i after %i ms waits %p ms", (attempt, waited, delay) => {
    expect(nextBusyDelay(journalRetryPolicy, attempt, waited)).toBe(delay);
  });
});
