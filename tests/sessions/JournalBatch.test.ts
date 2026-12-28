import { describe, expect, test } from "bun:test";

import { AiAskRequestedEvent, AiMessageAppendedEvent, AiPermissionRequestedEvent, AiToolApprovalRequestedEvent, AiToolCallsRequestedEvent, AiToolStartedEvent, AiTurnSuspendedEvent } from "@agent-harness/agent/events/Kinds";
import type { AiAgentEvent } from "@agent-harness/agent/events/Kinds";
import { AiAgentEventKind } from "@agent-harness/agent";
import { askUserQuestion } from "@agent-harness/agent/tools/Ask";
import { AiToolCallSchema } from "@agent-harness/agent/tools/Call";
import { AiRole, aiMessageFromText } from "@agent-harness/core/Messages";
import { askPermission } from "@agent-harness/core/ask/index";
import { SessionJournal, newJournalPolicy } from "@agent-harness/sessions/Journal";
import { BatchActionKind, BatchEventKind, BatchPhase, batchIdle, batchStep } from "@agent-harness/sessions/JournalBatch";
import { newSession, newSessionTurn, type SessionMessage, type SessionTurn } from "@agent-harness/sessions/records/index";
import type { ISessionUnitOfWork } from "@agent-harness/sessions/repositories/index";

const at = new Date(Date.UTC(2026, 0, 1, 12, 0, 0));

/** What survives a crash: rows of committed units only. */
class Disk {
  readonly messages: SessionMessage[] = [];
  readonly marks = new Set<string>();
}

class FakeUnit {
  commits = 0;
  rollbacks = 0;
  failMark = false;
  private pendingMessages: SessionMessage[] = [];
  private pendingMarks: string[] = [];

  constructor(readonly disk: Disk = new Disk()) {}

  readonly events = {
    applied: async (turnId: string, seq: number): Promise<boolean> => this.disk.marks.has(`${turnId}:${seq}`),
    mark: async (turnId: string, seq: number): Promise<void> => {
      if (this.failMark) throw new Error("the database went away");
      this.pendingMarks.push(`${turnId}:${seq}`);
    },
  };

  readonly turns = {
    lockForUsage: async (): Promise<null> => null,
    save: async (): Promise<void> => undefined,
    move: async (): Promise<boolean> => true,
    touch: async (): Promise<boolean> => true,
    reload: async (): Promise<void> => undefined,
    personAsked: async (): Promise<void> => undefined,
    liveness: async (): Promise<null> => null,
  };

  readonly messages = {
    count: async (): Promise<number> => this.disk.messages.length + this.pendingMessages.length,
    append: async (row: SessionMessage): Promise<void> => void this.pendingMessages.push(row),
  };

  readonly toolCalls = {
    get: async (): Promise<null> => null,
    add: async (): Promise<void> => undefined,
    save: async (): Promise<void> => undefined,
  };

  async commit(): Promise<void> {
    this.commits += 1;
    this.disk.messages.push(...this.pendingMessages);
    for (const mark of this.pendingMarks) this.disk.marks.add(mark);
    this.pendingMessages = [];
    this.pendingMarks = [];
  }

  async rollback(): Promise<void> {
    this.rollbacks += 1;
    this.pendingMessages = [];
    this.pendingMarks = [];
  }
}

function setup(options: { readonly flushMs?: number; readonly maxBatchEvents?: number; readonly disk?: Disk; readonly turn?: SessionTurn } = {}) {
  const unit = new FakeUnit(options.disk);
  const session = newSession({ agentRef: "a", sessionType: "chat", ownerId: "alice" });
  const turn = options.turn ?? newSessionTurn({ sessionId: session.id, originTimelineId: "t", depth: 0 });
  const journal = new SessionJournal(unit as unknown as ISessionUnitOfWork, session, turn, newJournalPolicy(), { flushMs: options.flushMs ?? 60_000, maxBatchEvents: options.maxBatchEvents });
  return { unit, journal, turn, session };
}

function envelope(turnId: string, seq: number) {
  return { id: `${turnId}:${seq}`, agentId: "agent", turnId, seq, at };
}

function messageEvent(turnId: string, seq: number, id = `m${seq}`): AiAgentEvent {
  return AiMessageAppendedEvent.schema.parse({ ...envelope(turnId, seq), message: aiMessageFromText(AiRole.USER, "hello", { id }), index: 0, producedBy: "request" });
}

const call = AiToolCallSchema.parse({ callId: "c1", toolUseId: "use-c1", step: 1, name: "search", state: "pending", sourceMessageId: "m1", sourceContentIndex: 0, input: { title: "T", questions: [{ id: "q1", title: "Which?" }] } });

const RISKY: readonly [string, (turnId: string) => AiAgentEvent][] = [
  [AiAgentEventKind.AskRequested, (id) => AiAskRequestedEvent.schema.parse({ ...envelope(id, 1), call, ask: askUserQuestion(call) })],
  [AiAgentEventKind.ToolApprovalRequested, (id) => AiToolApprovalRequestedEvent.schema.parse({ ...envelope(id, 1), call, askId: "a1", access: "write" })],
  [AiAgentEventKind.PermissionRequested, (id) => AiPermissionRequestedEvent.schema.parse({ ...envelope(id, 1), ask: askPermission({ id: "p1", capability: "read_path", scope: "docs" }) })],
  [AiAgentEventKind.ToolCallsRequested, (id) => AiToolCallsRequestedEvent.schema.parse({ ...envelope(id, 1), step: 1, calls: [call] })],
  [AiAgentEventKind.ToolStarted, (id) => AiToolStartedEvent.schema.parse({ ...envelope(id, 1), call: { ...call, state: "running" } })],
  [AiAgentEventKind.TurnSuspended, (id) => AiTurnSuspendedEvent.schema.parse({ ...envelope(id, 1), node: "main", step: 1, waiting: [], spend: {} })],
];

describe("the batch machine", () => {
  test.each([
    ["idle, one event: buffer and arm the timer", 256, 1, BatchActionKind.ArmTimer, BatchPhase.Buffering],
    ["idle, a batch of one: write at once", 1, 1, BatchActionKind.Write, BatchPhase.Idle],
  ])("%s", (_name, max, _n, action, phase) => {
    const step = batchStep(batchIdle, { kind: BatchEventKind.Enqueue, event: messageEvent("t", 1) }, max);
    expect([step.action.kind, step.state.phase]).toEqual([action, phase]);
  });

  test("a flush of an empty buffer does nothing", () => {
    expect(batchStep(batchIdle, { kind: BatchEventKind.Flush }).action.kind).toBe(BatchActionKind.None);
  });

  test("a failed machine throws the stored error for every enqueue and flush", () => {
    const failed = batchStep(batchIdle, { kind: BatchEventKind.Fail, error: "boom" }).state;
    expect(batchStep(failed, { kind: BatchEventKind.Flush }).action).toEqual({ kind: BatchActionKind.Throw, error: "boom" });
    expect(batchStep(failed, { kind: BatchEventKind.Enqueue, event: messageEvent("t", 1) }).action).toEqual({ kind: BatchActionKind.Throw, error: "boom" });
  });
});

describe("the journal's group commit", () => {
  test("50 events that need no flush commit once, at the flush", async () => {
    const { unit, journal, turn } = setup();
    for (let seq = 1; seq <= 50; seq++) await journal.commit(messageEvent(turn.id, seq));
    expect(unit.commits).toBe(0);
    await journal.flush();
    expect([unit.commits, unit.disk.messages.length]).toEqual([1, 50]);
  });

  test("the 256th buffered event flushes the batch", async () => {
    const { unit, journal, turn } = setup();
    for (let seq = 1; seq <= 255; seq++) await journal.commit(messageEvent(turn.id, seq));
    expect(unit.commits).toBe(0);
    await journal.commit(messageEvent(turn.id, 256));
    expect([unit.commits, unit.disk.messages.length]).toEqual([1, 256]);
  });

  test("the timer flushes a batch after its interval", async () => {
    const { unit, journal, turn } = setup({ flushMs: 20 });
    await journal.commit(messageEvent(turn.id, 1));
    expect(unit.commits).toBe(0);
    const stop = Date.now() + 2000;
    while (unit.commits === 0 && Date.now() < stop) await Bun.sleep(5);
    expect([unit.commits, unit.disk.messages.length]).toEqual([1, 1]);
  });

  test.each(RISKY)("%s flushes at once, with the events before it", async (_kind, make) => {
    const { unit, journal, turn } = setup();
    await journal.commit(messageEvent(turn.id, 2));
    const event = make(turn.id);
    await journal.commit({ ...event, seq: 3 } as AiAgentEvent);
    expect([unit.commits, unit.disk.messages.length]).toEqual([1, 1]);
  });

  test("messages are stored in seq order across batches", async () => {
    const { unit, journal, turn } = setup({ maxBatchEvents: 2 });
    for (let seq = 1; seq <= 6; seq++) await journal.commit(messageEvent(turn.id, seq));
    expect(unit.commits).toBe(3);
    expect(unit.disk.messages.map((row) => row.id)).toEqual(["m1", "m2", "m3", "m4", "m5", "m6"]);
  });

  test("an event with an applied seq, and a duplicate in one batch, write nothing", async () => {
    const disk = new Disk();
    const { unit, journal, turn } = setup({ disk });
    disk.marks.add(`${turn.id}:1`);
    await journal.commit(messageEvent(turn.id, 1));
    await journal.commit(messageEvent(turn.id, 2));
    await journal.commit(messageEvent(turn.id, 2));
    await journal.flush();
    expect(unit.disk.messages.map((row) => row.id)).toEqual(["m2"]);
  });

  test("a failed flush rolls the whole batch back and every later call rethrows its error", async () => {
    const { unit, journal, turn } = setup();
    await journal.commit(messageEvent(turn.id, 1));
    await journal.commit(messageEvent(turn.id, 2));
    unit.failMark = true;
    await expect(journal.flush()).rejects.toThrow("the database went away");
    unit.failMark = false;
    await expect(journal.commit(messageEvent(turn.id, 3))).rejects.toThrow("the database went away");
    await expect(journal.flush()).rejects.toThrow("the database went away");
    expect([unit.rollbacks, unit.commits, unit.disk.messages.length]).toEqual([1, 0, 0]);
  });

  test("a failed timer flush is thrown by the next commit", async () => {
    const { unit, journal, turn } = setup({ flushMs: 10 });
    unit.failMark = true;
    await journal.commit(messageEvent(turn.id, 1));
    const stop = Date.now() + 2000;
    while (unit.rollbacks === 0 && Date.now() < stop) await Bun.sleep(5);
    await expect(journal.commit(messageEvent(turn.id, 2))).rejects.toThrow("the database went away");
  });

  test("after a crash, flushed events are stored, buffered ones are lost, and a new journal resumes without duplicates", async () => {
    const first = setup();
    await first.journal.commit(messageEvent(first.turn.id, 1));
    await first.journal.commit(messageEvent(first.turn.id, 2));
    await first.journal.flush();
    await first.journal.commit(messageEvent(first.turn.id, 3));
    const disk = first.unit.disk;
    expect(disk.messages.map((row) => row.id)).toEqual(["m1", "m2"]);
    const second = setup({ disk, turn: first.turn });
    for (let seq = 1; seq <= 4; seq++) await second.journal.commit(messageEvent(first.turn.id, seq));
    await second.journal.flush();
    expect(disk.messages.map((row) => row.id)).toEqual(["m1", "m2", "m3", "m4"]);
  });

  test("reading sees the buffered events", async () => {
    const { unit, journal, turn } = setup();
    await journal.commit(messageEvent(turn.id, 1));
    const seen = await journal.reading(async () => unit.disk.messages.length);
    expect(seen).toBe(1);
  });

  test("a heartbeat writes the buffer first", async () => {
    const { unit, journal, turn } = setup();
    await journal.commit(messageEvent(turn.id, 1));
    await journal.heartbeat(at);
    expect(unit.disk.messages).toHaveLength(1);
  });
});
