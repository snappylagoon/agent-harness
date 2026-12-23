import { afterAll, describe, expect, test } from "bun:test";

import { AiJobState } from "@agent-harness/agent/tools/Jobs";
import { type Timer, TimerState } from "@agent-harness/core";
import { EventType } from "../../packages/event-bus/src";
import {
  MemoryChangeAction,
  newSessionApprovalAsk,
  type SessionApprovalAsk,
  newSessionJob,
  newSessionMemoryChange,
  newBrowserProfile,
  newToolGroup,
  SessionApprovalState,
  SessionMoveKind,
  SessionTurnState,
  TurnEventKind,
} from "@agent-harness/sessions";
import type { ISessionUnitOfWork } from "@agent-harness/sessions/repositories/UnitOfWork";
import { eventsCommitted, onEventsCommitted } from "@agent-harness/storage";
import { seedSession, seedTurn, START } from "../db/support";
import { openTestStore, type TestStore } from "../event-bus/StoreSupport";

const store: TestStore = await openTestStore();
afterAll(async () => await store.close());

type Seeded = Awaited<ReturnType<typeof seedSession>>;

async function open(): Promise<{ uow: ISessionUnitOfWork; seeded: Seeded; head: () => Promise<number> }> {
  const uow = await store.storage.unitOfWork();
  const seeded = await seedSession(uow);
  await uow.commit();
  const head = async (): Promise<number> => {
    const fresh = await store.storage.unitOfWork();
    try {
      return await (fresh as unknown as { eventLog: { head(): Promise<number> } }).eventLog.head();
    } finally {
      await fresh.commit();
    }
  };
  return { uow, seeded, head };
}

async function eventsAfter(seq: number, storage = store.storage) {
  const fresh = await storage.unitOfWork();
  try {
    return await (fresh as unknown as { eventLog: { read(a: number, l: number): Promise<{ type: string; subject: string | null; data: Record<string, unknown> }[]> } }).eventLog.read(seq, 100);
  } finally {
    await fresh.commit();
  }
}

const askOf = (id: string, s: Seeded): SessionApprovalAsk =>
  newSessionApprovalAsk({ id, askId: "k", rootSessionId: s.session.id, raisedSessionId: s.session.id, raisedTurnId: "t", path: [s.session.id], tool: "bash", createdAt: START });

type Row = {
  name: string;
  run: (uow: ISessionUnitOfWork, s: Seeded) => Promise<void>;
  type: string;
  subject: (s: Seeded) => string;
  keys: string[];
};

const timerRow = (id: string, sessionId: string): Timer => ({
  id, tenant: "default", sessionId, name: id, schedule: { kind: "every", every_seconds: 600 }, template: "t", tools: [], access: "read", state: TimerState.Active,
  nextDueAt: START, lastFiredAt: null, fireCount: 0, failures: 0, error: null, createdBy: "ann", createdAt: START, updatedAt: START,
});

const ROWS: Row[] = [
  {
    name: "timer add",
    run: async (u, s) => await u.timers.add(timerRow("tm_add", s.session.id)),
    type: EventType.TimerCreated,
    subject: () => "tm_add",
    keys: ["timer_id", "session_id", "status", "fire_count"],
  },
  {
    name: "timer move",
    run: async (u, s) => {
      const before = timerRow("tm_move", s.session.id);
      await u.timers.add(before);
      await u.timers.move({ ...before, fireCount: 1 }, { state: TimerState.Active, nextDueAt: START });
    },
    type: EventType.TimerUpdated,
    subject: () => "tm_move",
    keys: ["timer_id", "session_id", "status", "fire_count"],
  },
  { name: "session save", run: async (u, s) => await u.sessions.save(s.session), type: EventType.SessionUpdated, subject: (s) => s.session.id, keys: ["session_id"] },
  { name: "session move", run: async (u, s) => void (await u.sessions.move(s.session, SessionMoveKind.Suspend)), type: EventType.SessionUpdated, subject: (s) => s.session.id, keys: ["session_id"] },
  { name: "session title", run: async (u, s) => await u.sessions.setTitle(s.session.id, "T", null), type: EventType.SessionUpdated, subject: (s) => s.session.id, keys: ["session_id", "title"] },
  { name: "session delete", run: async (u, s) => void (await u.sessions.delete(s.session.id)), type: EventType.SessionDeleted, subject: (s) => s.session.id, keys: ["session_id"] },
  {
    name: "job start",
    run: async (u, s) => await u.jobs.add(newSessionJob({ id: "j_start", sessionId: s.session.id, turnId: "t", callId: "c", tool: "x", startedAt: START })),
    type: EventType.JobStarted,
    subject: () => "j_start",
    keys: ["job_id", "session_id", "status"],
  },
  {
    name: "job finish",
    run: async (u, s) => {
      await u.jobs.add(newSessionJob({ id: "j_fin", sessionId: s.session.id, turnId: "t", callId: "c", tool: "x", startedAt: START }));
      await u.jobs.finish("j_fin", { state: AiJobState.Succeeded, at: START });
    },
    type: EventType.JobFinished,
    subject: () => "j_fin",
    keys: ["job_id", "session_id", "status"],
  },
  {
    name: "job fail",
    run: async (u, s) => {
      await u.jobs.add(newSessionJob({ id: "j_bad", sessionId: s.session.id, turnId: "t", callId: "c", tool: "x", startedAt: START }));
      await u.jobs.markLost("j_bad", START);
    },
    type: EventType.JobFailed,
    subject: () => "j_bad",
    keys: ["job_id", "session_id", "status"],
  },
  {
    name: "delegate finish",
    run: async (u, s) => {
      await u.sessions.add({ ...s.session, id: "child", activeTimelineId: null });
      await u.jobs.add(newSessionJob({ id: "j_del", sessionId: s.session.id, turnId: "t", callId: "c", tool: "x", startedAt: START, childSessionId: "child" }));
      await u.jobs.finish("j_del", { state: AiJobState.Succeeded, at: START });
    },
    type: EventType.DelegateFinished,
    subject: () => "child",
    keys: ["session_id", "parent_session_id", "job_id", "status"],
  },
  {
    name: "ask raised",
    run: async (u, s) => await u.approvalAsks.add(newSessionApprovalAsk({ id: "a_raise", askId: "k", rootSessionId: s.session.id, raisedSessionId: s.session.id, raisedTurnId: "t", path: [s.session.id], tool: "bash", createdAt: START })),
    type: EventType.ApprovalAsked,
    subject: () => "a_raise",
    keys: ["approval_id", "session_id", "tool"],
  },
  {
    name: "ask closed",
    run: async (u, s) => {
      await u.approvalAsks.add(newSessionApprovalAsk({ id: "a_close", askId: "k", rootSessionId: s.session.id, raisedSessionId: s.session.id, raisedTurnId: "t", path: [s.session.id], tool: "bash", createdAt: START }));
      await u.approvalAsks.close("a_close", { state: SessionApprovalState.Answered, at: START });
    },
    type: EventType.ApprovalSettled,
    subject: () => "a_close",
    keys: ["approval_id", "session_id", "tool", "decision"],
  },
  {
    name: "ask settled by a person",
    run: async (u, s) => {
      await u.approvalAsks.add(askOf("a_by", s));
      await u.approvalAsks.close("a_by", { state: SessionApprovalState.Answered, answeredBy: "ann", at: START });
    },
    type: EventType.ApprovalSettled,
    subject: () => "a_by",
    keys: ["approval_id", "session_id", "tool", "decision", "actor_id", "actor_kind"],
  },
  {
    name: "ask claimed",
    run: async (u, s) => {
      await u.approvalAsks.add(askOf("a_claim", s));
      await u.approvalClaims.claim("a_claim", "ann", START, new Date(START.getTime() + 60_000));
    },
    type: EventType.ApprovalClaimed,
    subject: () => "a_claim",
    keys: ["approval_id", "session_id", "actor_id", "actor_kind"],
  },
  {
    name: "claim released",
    run: async (u, s) => {
      await u.approvalAsks.add(askOf("a_rel", s));
      await u.approvalClaims.claim("a_rel", "ann", START, new Date(START.getTime() + 60_000));
      await u.approvalClaims.release("a_rel", "ann");
    },
    type: EventType.ApprovalReleased,
    subject: () => "a_rel",
    keys: ["approval_id", "session_id", "actor_id", "actor_kind"],
  },
  {
    name: "memory change",
    run: async (u, s) => await u.memories.addChange(newSessionMemoryChange({ id: "mc", sessionId: s.session.id, tenant: "default", action: MemoryChangeAction.Added, memoryIds: ["m1"], at: START })),
    type: EventType.MemoryChanged,
    subject: () => "m1",
    keys: ["memory_id", "change", "change_id", "session_id"],
  },
  {
    name: "turn waiting",
    run: async (u, s) => {
      const turn = await seedTurn(u, s.session, s.timeline, 0);
      await u.turns.move(turn, { kind: TurnEventKind.HoldApproval });
    },
    type: EventType.TurnWaiting,
    subject: (s) => s.session.id,
    keys: ["session_id", "turn_id", "state", "reason", "ask_id"],
  },
  {
    name: "turn resumed after held approval",
    run: async (u, s) => {
      const turn = await seedTurn(u, s.session, s.timeline, 0);
      await u.turns.move(turn, { kind: TurnEventKind.HoldApproval });
      await u.turns.move(turn, { kind: TurnEventKind.ReleaseApproval });
    },
    type: EventType.TurnStarted,
    subject: (s) => s.session.id,
    keys: ["session_id", "turn_id", "state", "actor_id", "actor_kind"],
  },
  {
    name: "turn ended",
    run: async (u, s) => {
      const turn = await seedTurn(u, s.session, s.timeline, 0);
      await u.turns.move(turn, { kind: TurnEventKind.End, to: SessionTurnState.FinalAnswer });
    },
    type: EventType.TurnEnded,
    subject: (s) => s.session.id,
    keys: ["session_id", "turn_id", "state", "outcome"],
  },
  {
    name: "turn cancelled",
    run: async (u, s) => {
      const turn = await seedTurn(u, s.session, s.timeline, 0, { state: SessionTurnState.Pending });
      await u.turns.cancelPending(turn.id, START, "stop");
    },
    type: EventType.TurnCancelled,
    subject: (s) => s.session.id,
    keys: ["session_id", "turn_id", "state", "actor_id", "actor_kind"],
  },
];

describe("storage writes append their events", () => {
  test.each(ROWS)("$name", async (row) => {
    const { uow, seeded, head } = await open();
    const before = await head();
    await row.run(uow, seeded);
    await uow.commit();
    const found = (await eventsAfter(before)).filter((event) => event.type === row.type);
    expect(found.length).toBeGreaterThanOrEqual(1);
    const event = found[found.length - 1]!;
    expect(event.subject).toBe(row.subject(seeded));
    expect(Object.keys(event.data).sort()).toEqual([...row.keys, "tenant", "owner_id"].sort());
    expect(event.data).toMatchObject({ tenant: seeded.session.tenant, owner_id: seeded.session.ownerId });
  });

  const group = () => newToolGroup({ id: "web", name: "Web", description: "", members: ["browser_*"] });

  test.each([
    ["put creates", async (u: ISessionUnitOfWork) => void (await u.toolGroups.put(group())), 1],
    ["put replaces", async (u: ISessionUnitOfWork) => { await u.toolGroups.put(group()); await u.toolGroups.put({ ...group(), members: ["bash"] }); }, 2],
    ["delete of a row", async (u: ISessionUnitOfWork) => { await u.toolGroups.put(group()); await u.toolGroups.delete("web"); }, 2],
    ["delete of a missing id", async (u: ISessionUnitOfWork) => void (await u.toolGroups.delete("missing")), 0],
  ])("tool group %s: tool_groups.changed with the group id only, %#", async (_name, run, count) => {
    const { uow, head } = await open();
    const before = await head();
    await run(uow);
    await uow.commit();
    const found = (await eventsAfter(before)).filter((event) => event.type === EventType.ToolGroupsChanged);
    expect(found.length).toBe(count);
    for (const event of found) {
      expect(event.data).toEqual({ group_id: event.subject });
    }
    await store.storage.unitOfWork().then(async (fresh) => { await fresh.toolGroups.delete("web"); await fresh.commit(); });
  });

  const profile = () => newBrowserProfile({ id: "news", name: "News", mode: "allow_list", patterns: ["a.com"] });

  test.each([
    ["put creates", async (u: ISessionUnitOfWork) => void (await u.browserProfiles.put(profile())), 1],
    ["put replaces with a change", async (u: ISessionUnitOfWork) => { await u.browserProfiles.put(profile()); await u.browserProfiles.put({ ...profile(), patterns: ["b.com"] }); }, 2],
    ["put of identical content", async (u: ISessionUnitOfWork) => { await u.browserProfiles.put(profile()); await u.browserProfiles.put(profile()); }, 1],
    ["delete of a row", async (u: ISessionUnitOfWork) => { await u.browserProfiles.put(profile()); await u.browserProfiles.delete("news"); }, 2],
    ["delete of a missing id", async (u: ISessionUnitOfWork) => void (await u.browserProfiles.delete("missing")), 0],
  ])("browser profile %s: browser_profiles.changed with the profile id only, %#", async (_name, run, count) => {
    const { uow, head } = await open();
    const before = await head();
    await run(uow);
    await uow.commit();
    const found = (await eventsAfter(before)).filter((event) => event.type === EventType.BrowserProfilesChanged);
    expect(found.length).toBe(count);
    for (const event of found) {
      expect(event.data).toEqual({ profile_id: event.subject });
    }
    await store.storage.unitOfWork().then(async (fresh) => { await fresh.browserProfiles.delete("news"); await fresh.commit(); });
  });

  test("a rolled back unit appends nothing", async () => {
    const { uow, seeded, head } = await open();
    const before = await head();
    await uow.sessions.save(seeded.session);
    await uow.rollback();
    expect(await eventsAfter(before)).toEqual([]);
  });

  test("the event and its row commit together", async () => {
    const { uow, seeded, head } = await open();
    const before = await head();
    await uow.sessions.setTitle(seeded.session.id, "Hello", null);
    await uow.commit();
    expect((await eventsAfter(before)).map((event) => event.type)).toEqual([EventType.SessionUpdated]);
    expect((await uow.sessions.get(seeded.session.id))?.title).toBe("Hello");
    await uow.commit();
  });

  test("a commit wakes the in-process listeners, once", async () => {
    const { uow, seeded } = await open();
    let woken = 0;
    const off = onEventsCommitted(() => (woken += 1));
    await uow.sessions.save(seeded.session);
    expect(woken).toBe(0);
    await uow.commit();
    expect(woken).toBe(1);
    eventsCommitted();
    off();
    eventsCommitted();
    expect(woken).toBe(2);
  });
});
