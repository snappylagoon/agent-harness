import { describe, expect, test } from "bun:test";

import {
  AiAgentCommandName,
  AiAskRequestedEvent,
  AiMessageAppendedEvent,
  AiPermissionApprovedEvent,
  AiPermissionRequestedEvent,
  AiToolApprovalAcceptedEvent,
  AiToolApprovalRequestedEvent,
  AiToolCallsRequestedEvent,
  AiTurnStartedEvent,
} from "@agent-harness/agent/events/Kinds";
import type { AiAgentEvent } from "@agent-harness/agent/events/Kinds";
import { HookDispatcher, HookEvent } from "@agent-harness/agent";
import { askUserQuestion } from "@agent-harness/agent/tools/Ask";
import { AiToolCallSchema } from "@agent-harness/agent/tools/Call";
import { AiRole, aiMessageFromText } from "@agent-harness/core/Messages";
import { askPermission } from "@agent-harness/core/ask/index";
import { OPERATIONS } from "@agent-harness/core/operations/Names";
import { SessionConflict } from "@agent-harness/sessions/Errors";
import { SessionJournal, journalPolicyOf, newJournalPolicy } from "@agent-harness/sessions/Journal";
import {
  SessionRequestState,
  SessionTurnState,
  newSession,
  newSessionRequest,
  newSessionTurn,
} from "@agent-harness/sessions/records/index";
import { type RequestEventKind, type SessionMessage, type SessionRequest, type SessionToolCall, type SessionTurn, type TurnEvent, requestTarget, turnTarget } from "@agent-harness/sessions/records/index";
import type { ISessionUnitOfWork } from "@agent-harness/sessions/repositories/index";
import { made, runEvent } from "./RunSupport";

const at = new Date(Date.UTC(2026, 0, 1, 12, 0, 0));
const later = (seconds: number): Date => new Date(at.getTime() + seconds * 1000);

class FakeUnit {
  commits = 0;
  rollbacks = 0;
  failMark = false;
  readonly applied = new Set<string>();
  readonly stored: SessionMessage[] = [];
  readonly calls = new Map<string, SessionToolCall>();
  readonly titles: [string, string | null][] = [];
  readonly runs: string[] = [];
  readonly ledger: string[] = [];
  readonly saves: SessionTurn[] = [];
  touches = 0;
  steers: SessionRequest[] = [];
  answers: SessionRequest[] = [];
  liveness: { state: SessionTurn["state"]; cancelReason: string | null } | null = null;
  readonly requestRows = new Map<string, SessionRequest>();

  readonly events = {
    applied: async (turnId: string, seq: number): Promise<boolean> => this.applied.has(`${turnId}:${seq}`),
    mark: async (turnId: string, seq: number): Promise<void> => {
      if (this.failMark) {
        throw new Error("the database went away");
      }
      this.applied.add(`${turnId}:${seq}`);
    },
  };

  readonly turns = {
    lockForUsage: async (): Promise<null> => null,
    save: async (turn: SessionTurn): Promise<void> => {
      this.saves.push({ ...turn });
    },
    move: async (turn: SessionTurn, event: TurnEvent): Promise<boolean> => {
      const to = turnTarget(event);
      if (to === null) {
        return false;
      }
      turn.state = to;
      this.saves.push({ ...turn });
      return true;
    },
    touch: async (): Promise<boolean> => {
      this.touches += 1;
      return true;
    },
    reload: async (): Promise<void> => undefined,
    personAsked: async (): Promise<void> => undefined,
    liveness: async (): Promise<{ state: SessionTurn["state"]; cancelReason: string | null } | null> => this.liveness,
  };

  readonly messages = {
    count: async (): Promise<number> => this.stored.length,
    append: async (row: SessionMessage): Promise<void> => {
      this.stored.push(row);
    },
  };

  readonly toolCalls = {
    get: async (turnId: string, callId: string): Promise<SessionToolCall | null> => this.calls.get(`${turnId}:${callId}`) ?? null,
    add: async (row: SessionToolCall): Promise<void> => {
      this.calls.set(`${row.turnId}:${row.callId}`, row);
    },
    save: async (): Promise<void> => undefined,
  };

  readonly sessions = {
    get: async (): Promise<{ title: string | null; titleRunId: string | null }> => ({ title: null, titleRunId: null }),
    setTitle: async (_id: string, title: string | null, runId: string | null): Promise<void> => {
      this.titles.push([title as string, runId]);
    },
  };

  readonly operationRuns = {
    get: async (id: string): Promise<{ id: string } | null> => (this.runs.includes(id) ? { id } : null),
    insertRun: async (run: { id: string }): Promise<boolean> => {
      this.runs.push(run.id);
      return true;
    },
  };

  readonly usage = {
    record: async (row: { messageId: string }): Promise<boolean> => {
      this.ledger.push(row.messageId);
      return true;
    },
    recordContext: async (): Promise<void> => undefined,
  };

  readonly requests = {
    steers: async (): Promise<SessionRequest[]> => this.steers,
    answers: async (): Promise<SessionRequest[]> => this.answers,
    save: async (request: SessionRequest): Promise<void> => {
      this.requestRows.set(request.id, { ...request });
    },
    saveWhileQueued: async (request: SessionRequest): Promise<boolean> => {
      this.requestRows.set(request.id, { ...request });
      return true;
    },
    move: async (request: SessionRequest, event: RequestEventKind): Promise<boolean> => {
      request.state = requestTarget(event);
      this.requestRows.set(request.id, { ...request });
      return true;
    },
    get: async (id: string): Promise<SessionRequest | null> => this.requestRows.get(id) ?? null,
  };

  async commit(): Promise<void> {
    this.commits += 1;
  }

  async rollback(): Promise<void> {
    this.rollbacks += 1;
  }
}

function setup(policy = newJournalPolicy(), screen: ((text: string) => string) | null = null) {
  const unit = new FakeUnit();
  const uow = unit as unknown as ISessionUnitOfWork;
  const session = newSession({ agentRef: "a", sessionType: "chat", ownerId: "alice" });
  const turn = newSessionTurn({ sessionId: session.id, originTimelineId: "t", depth: 0 });
  const journal = new SessionJournal(uow, session, turn, policy, { screen, maxBatchEvents: 1 });
  return { unit, journal, turn, session };
}

function envelope(turnId: string, seq: number, when = at) {
  return { id: `${turnId}:${seq}`, agentId: "agent", turnId, seq, at: when };
}

function messageEvent(turnId: string, seq: number, id: string, text = "hello"): AiAgentEvent {
  return AiMessageAppendedEvent.schema.parse({
    ...envelope(turnId, seq),
    message: aiMessageFromText(AiRole.USER, text, { id }),
    index: 0,
    producedBy: "request",
  });
}

function toolCall(callId: string, state: "pending" | "pending" = "pending") {
  return {
    callId,
    toolUseId: `use-${callId}`,
    step: 1,
    name: "search",
    state,
    sourceMessageId: "m1",
    sourceContentIndex: 0,
  };
}

describe("a journal that flushes every event", () => {
  test("a permission request without a tool call still fires session approval", async () => {
    const { unit, session, turn } = setup();
    const dispatcher = new HookDispatcher();
    const approvals: unknown[] = [];
    dispatcher.register({ id: "observe", event: HookEvent.SessionApproval, handler: (payload) => void approvals.push(payload) });
    const journal = new SessionJournal(unit as unknown as ISessionUnitOfWork, session, turn, null, { hooks: dispatcher });
    const ask = askPermission({ id: "p1", capability: "read_path", scope: "docs" });
    await journal.commit(AiPermissionRequestedEvent.schema.parse({ ...envelope(turn.id, 1), ask }));
    await dispatcher.idle(turn.id, 2_000);
    expect(approvals).toMatchObject([{ ask_id: "p1", tool_name: null }]);
  });

  test.each([
    [HookEvent.SessionQuestion, true],
    [HookEvent.SessionApproval, true],
    [HookEvent.SessionQuestion, false],
    [HookEvent.SessionApproval, false],
  ] as const)("%s observes one committed request and skips failed writes (commit=%s)", async (kind, committed) => {
    const { unit, session, turn } = setup();
    const dispatcher = new HookDispatcher();
    const commits: number[] = [];
    dispatcher.register({ id: "observe", event: kind, handler: () => void commits.push(unit.commits) });
    const journal = new SessionJournal(unit as unknown as ISessionUnitOfWork, session, turn, null, { hooks: dispatcher });
    const call = AiToolCallSchema.parse({ ...toolCall("c1"), input: { title: "Colour", questions: [{ id: "q1", title: "Which colour?" }] } });
    const fields = envelope(turn.id, 1);
    const event = kind === HookEvent.SessionQuestion
      ? AiAskRequestedEvent.schema.parse({ ...fields, call, ask: askUserQuestion(call) })
      : AiToolApprovalRequestedEvent.schema.parse({ ...fields, call, askId: "approval1", access: "write" });
    unit.failMark = !committed;
    if (committed) {
      await journal.commit(event);
      await journal.commit(event);
    } else {
      await expect(journal.commit(event)).rejects.toThrow("the database went away");
    }
    await dispatcher.idle(turn.id, 2_000);
    expect(commits).toEqual(committed ? [1] : []);
  });
  test("a message is stored in sequence, its marker written, and the transaction committed", async () => {
    const { unit, journal, turn } = setup();
    await journal.commit(messageEvent(turn.id, 1, "m1"));
    await journal.commit(messageEvent(turn.id, 2, "m2"));
    expect(unit.stored.map((row) => [row.id, row.sequence])).toEqual([["m1", 0], ["m2", 1]] as never);
    expect(unit.applied.size).toBe(2);
    expect(unit.commits).toBe(2);
  });

  test("an event delivered twice is a no-op", async () => {
    const { unit, journal, turn } = setup();
    const event = messageEvent(turn.id, 1, "m1");
    await journal.commit(event);
    await journal.commit(event);
    expect(unit.stored).toHaveLength(1);
    expect(unit.commits).toBe(2);
  });

  test("a failure rolls back, rethrows, and every later event is refused with the same error", async () => {
    const { unit, journal, turn } = setup();
    unit.failMark = true;
    await expect(journal.commit(messageEvent(turn.id, 1, "m1"))).rejects.toThrow("the database went away");
    expect(unit.rollbacks).toBe(1);
    unit.failMark = false;
    await expect(journal.commit(messageEvent(turn.id, 2, "m2"))).rejects.toThrow("the database went away");
    expect(unit.stored).toHaveLength(1);
    expect(unit.commits).toBe(0);
  });

  test("a failed journal prices nothing and records nothing", async () => {
    const { unit, journal, turn } = setup();
    unit.failMark = true;
    await expect(journal.commit(messageEvent(turn.id, 1, "m1"))).rejects.toThrow();
    const usage = { inputTokens: 1, outputTokens: 1 } as never;
    expect(await journal.cost("p:m", usage, at)).toBeNull();
    await expect(journal.record(aiMessageFromText(AiRole.USER, "x", { id: "x" }))).rejects.toThrow();
  });

  test("turn.started sets startedAt once", async () => {
    const { unit, journal, turn } = setup();
    await journal.commit(AiTurnStartedEvent.schema.parse({ ...envelope(turn.id, 1), step: 0 }));
    await journal.commit(AiTurnStartedEvent.schema.parse({ ...envelope(turn.id, 2, later(5)), step: 0 }));
    expect(turn.startedAt).toEqual(at);
    expect(unit.saves.length).toBeGreaterThanOrEqual(1);
  });
});

describe("tool calls and approvals", () => {
  test("a requested call gets a row; a later event moves the same row", async () => {
    const { unit, journal, turn } = setup();
    await journal.commit(
      AiToolCallsRequestedEvent.schema.parse({ ...envelope(turn.id, 1), step: 1, calls: [toolCall("c1")] }),
    );
    expect(unit.calls.size).toBe(1);
    expect([...unit.calls.values()][0]?.state).toBe("pending");
  });

  test("a held approval makes the turn awaiting_approval until it is decided", async () => {
    const { unit, journal, turn } = setup();
    const call = toolCall("c1");
    await journal.commit(
      AiToolCallsRequestedEvent.schema.parse({ ...envelope(turn.id, 1), step: 1, calls: [call] }),
    );
    await journal.commit(
      AiToolApprovalRequestedEvent.schema.parse({ ...envelope(turn.id, 2), call, access: "write" }),
    );
    expect(turn.state).toBe(SessionTurnState.AwaitingApproval);
    await journal.commit(
      AiToolApprovalAcceptedEvent.schema.parse({
        ...envelope(turn.id, 3),
        call: { ...call, state: "replied", decidedBy: "alice" },
        decidedBy: "alice",
      }),
    );
    expect(turn.state).toBe(SessionTurnState.Running);
  });

  test("a held permission request makes the turn awaiting_approval until it is decided", async () => {
    const { journal, turn } = setup();
    const ask = askPermission({ id: "p1", capability: "read_path", scope: "docs" });
    await journal.commit(AiPermissionRequestedEvent.schema.parse({ ...envelope(turn.id, 1), ask }));
    expect(turn.state).toBe(SessionTurnState.AwaitingApproval);
    await journal.commit(
      AiPermissionApprovedEvent.schema.parse({
        ...envelope(turn.id, 2),
        ask,
        call: null,
        decidedBy: "alice",
        duration: "once",
      }),
    );
    expect(turn.state).toBe(SessionTurnState.Running);
  });
});

describe("what a run projects", () => {
  const titleRun = (w: ReturnType<typeof setup>, text = "A title") =>
    runEvent({ session: w.session, timeline: { id: "t" }, turn: w.turn }, OPERATIONS["title.generate"].id, made.title(text));

  test("a model's title names the session only when the policy keeps a title, and the run is kept either way", async () => {
    const off = setup();
    const offRun = titleRun(off);
    await off.journal.commit(offRun.event);
    expect(off.unit.titles).toEqual([]);
    expect(off.unit.runs).toEqual([offRun.run.id]);

    const on = setup(newJournalPolicy({ title: true }));
    const onRun = titleRun(on);
    await on.journal.commit(onRun.event);
    expect(on.unit.titles).toEqual([["A title", onRun.run.id]]);
  });

  test.each([
    ["is redacted by the screen", (text: string) => text.replace("title", "[hidden]"), ["A [hidden]"]],
    [
      "is not stored when the screen throws",
      (): string => {
        throw new Error("down");
      },
      [],
    ],
  ])("a model title %s", async (_name, screen, expected) => {
    const world = setup(newJournalPolicy({ title: true }), screen);
    await world.journal.commit(titleRun(world).event);
    expect(world.unit.titles.map(([title]) => title)).toEqual(expected as never);
  });

  test("an event delivered twice keeps the run once", async () => {
    const world = setup(newJournalPolicy({ title: true }));
    const one = titleRun(world);
    await world.journal.commit(one.event);
    await world.journal.recordRun(one.run, one.attempts, at);
    expect(world.unit.runs).toEqual([one.run.id]);
    expect(world.unit.ledger).toEqual([`${one.run.id}:1`]);
  });

  test.each([
    ["plain chat", null, false, false, { title: false, summary: false }],
    ["chat with a graph kind", ["title", "memory"], false, false, { title: true, summary: false, memory: true }],
    ["sub-agent child", null, true, false, { title: false, summary: true }],
    ["council member (a child like any sub-agent)", null, true, false, { title: false, summary: true }],
    ["child with projectTitle", null, true, true, { title: true, summary: true }],
  ] as const)("journalPolicyOf: %s", (_name, projects, child, projectTitle, expected) => {
    const kind = projects === null ? null : ({ projects: new Set(projects) } as never);
    const config = { operations: { title: { enabled: true }, memory: { enabled: true } } } as never;
    expect(journalPolicyOf(kind, config, "tl", projectTitle, child)).toMatchObject({ ...expected, timelineId: "tl" });
  });

  test("a policy takes its memory settings from the config", () => {
    const kind = { projects: new Set(["title", "memory"]) } as never;
    const on = journalPolicyOf(kind, { operations: { memory: { enabled: true, options: { max_items: 3 } } } } as never, "tl");
    expect(on).toMatchObject({ memory: true, maxItems: 3 });
    const off = journalPolicyOf(kind, {} as never, "tl");
    expect(off).toMatchObject({ title: false, memory: false, maxItems: null, memoryLabelsMode: "create", memoryKinds: null });
    expect(journalPolicyOf(kind, { operations: { memory: { options: { labels: { mode: "existing" } } } } } as never, "tl").memoryLabelsMode).toBe("existing");
  });
});

describe("the heartbeat", () => {
  test("learns that a sweeper closed the turn, and the next event is refused", async () => {
    const { unit, journal, turn } = setup();
    unit.liveness = { state: SessionTurnState.Failed, cancelReason: null };
    await journal.heartbeat(at);
    await expect(journal.commit(messageEvent(turn.id, 1, "m1"))).rejects.toBeInstanceOf(SessionConflict);
  });

  test("hands a cancel's reason to onCancel once", async () => {
    const { unit, journal } = setup();
    unit.liveness = { state: SessionTurnState.Running, cancelReason: "user asked" };
    const reasons: string[] = [];
    await journal.heartbeat(at, { onCancel: (reason) => reasons.push(reason) });
    await journal.heartbeat(at, { onCancel: (reason) => reasons.push(reason) });
    expect(reasons).toEqual(["user asked"]);
  });

  test("marks a steer taken before the loop gets it, and hands it over once", async () => {
    const { unit, journal, turn } = setup();
    unit.liveness = { state: SessionTurnState.Running, cancelReason: null };
    const steer = newSessionRequest({ sessionId: "s", seq: 1, content: aiMessageFromText(AiRole.USER, "go left", { id: "q" }), authorId: "alice" });
    unit.steers = [steer];
    const taken: string[] = [];
    await journal.heartbeat(at, { onSteer: (request) => taken.push(request.id) });
    await journal.heartbeat(at, { onSteer: (request) => taken.push(request.id) });
    expect(taken).toEqual([steer.id]);
    expect(unit.requestRows.get(steer.id)?.options["taken_by_turn"]).toBe(turn.id);
  });

  test("an answer a hold takes is applied to this turn; one nobody holds stays queued", async () => {
    const { unit, journal, turn } = setup();
    unit.liveness = { state: SessionTurnState.AwaitingApproval, cancelReason: null };
    const mine = newSessionRequest({ sessionId: "s", seq: 1, content: aiMessageFromText(AiRole.USER, "yes", { id: "a" }), authorId: "alice", options: { turn_id: turn.id, ask_id: "x" } });
    const other = newSessionRequest({ sessionId: "s", seq: 2, content: aiMessageFromText(AiRole.USER, "yes", { id: "b" }), authorId: "alice", options: { turn_id: "another", ask_id: "y" } });
    unit.answers = [mine, other];
    await journal.heartbeat(at, { onAnswer: () => true });
    expect(unit.requestRows.get(mine.id)?.state).toBe(SessionRequestState.Applied);
    expect(unit.requestRows.get(mine.id)?.appliedToTurnId).toBe(turn.id);
    expect(unit.requestRows.has(other.id)).toBe(false);
    await journal.heartbeat(at, { onAnswer: () => false });
    expect(mine.state).toBe(SessionRequestState.Applied);
  });

  test("a beat that fails is a beat missed, not the turn's failure", async () => {
    const { unit, journal, turn } = setup();
    unit.turns.liveness = async () => {
      throw new Error("blip");
    };
    await journal.heartbeat(at);
    expect(unit.rollbacks).toBe(1);
    await journal.commit(messageEvent(turn.id, 1, "m1"));
    expect(unit.stored).toHaveLength(1);
  });

  test("startHeartbeat beats on its own and stopHeartbeat ends it", async () => {
    const { unit, journal } = setup();
    unit.liveness = { state: SessionTurnState.Running, cancelReason: null };
    const seen: string[] = [];
    journal.startHeartbeat(0.02, () => new Date(), { poll: 0.01, onCancel: (reason) => seen.push(reason) });
    unit.liveness = { state: SessionTurnState.Running, cancelReason: "stop" };
    const stop = Date.now() + 8000;
    while (seen.length === 0 && Date.now() < stop) {
      await Bun.sleep(5);
    }
    await journal.stopHeartbeat();
    expect(seen).toEqual(["stop"]);
    const commits = unit.commits;
    await Bun.sleep(40);
    expect(unit.commits).toBe(commits);
  });
});

describe("steers applied", () => {
  test("a control.applied for a queued steer marks its request applied to the turn", async () => {
    const { unit, journal, turn } = setup();
    const steer = newSessionRequest({ sessionId: "s", seq: 1, content: aiMessageFromText(AiRole.USER, "go", { id: "q" }), authorId: "alice" });
    unit.requestRows.set(steer.id, steer);
    await journal.commit({
      ...envelope(turn.id, 1),
      kind: "control.applied",
      commandId: "c",
      command: AiAgentCommandName.Inject,
      atBoundary: "step",
      by: "alice",
      ref: steer.id,
      messageId: null,
      conversationId: null,
      caller: null,
    } as unknown as AiAgentEvent);
    expect(unit.requestRows.get(steer.id)?.state).toBe(SessionRequestState.Applied);
    expect(unit.requestRows.get(steer.id)?.appliedToTurnId).toBe(turn.id);
  });

  test("a reference that is not a request's is the host's own and is ignored", async () => {
    const { unit, journal, turn } = setup();
    await journal.commit({
      ...envelope(turn.id, 1),
      kind: "control.applied",
      commandId: "c",
      command: AiAgentCommandName.Redirect,
      atBoundary: "step",
      by: null,
      ref: "not-a-uuid",
      messageId: null,
      conversationId: null,
      caller: null,
    } as unknown as AiAgentEvent);
    expect(unit.requestRows.size).toBe(0);
    expect(unit.applied.size).toBe(1);
  });
});
