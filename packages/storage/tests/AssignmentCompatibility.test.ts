import { describe, expect, test } from "bun:test";
import { AgentRole } from "@agent-harness/core";
import { AiJobState } from "@agent-harness/agent";
import { EventType, assignmentEventTypeOf, type BusEvent } from "@agent-harness/event-bus";
import { newSessionAgent, newSessionJob, newSessionTurn, SessionTurnState } from "@agent-harness/sessions";
import type { MikroUnit } from "../src/orm/mikro/Unit";
import { MikroSessionAgentRepository } from "../src/orm/mikro/repositories/SessionAgents";
import { MikroEventLog } from "../src/orm/mikro/repositories/EventLog";
import { MikroSessionJobRepository } from "../src/orm/mikro/repositories/Jobs";
import { MikroSessionTurnRepository } from "../src/orm/mikro/repositories/Turns";

const at = new Date("2026-12-26T00:00:00Z");
const unitOf = (methods: object): MikroUnit => methods as MikroUnit;
const binding = (role: string) => newSessionAgent({
  id: "binding", tenant: "default", sessionId: "child", agentId: "builder", agentRevision: "1",
  definitionSnapshot: { definition: {} as never, instructions: "", skills: [] },
  role: role as AgentRole, boundAt: at,
});

// These contracts belong to the core/event-bus slices and must be integrated with this slice.
test("shared assignment contracts are available", () => {
  expect(AgentRole.Subagent).toBe("subagent");
  expect(EventType.AssignmentStarted).toBe("assignment.started");
  expect(EventType.AssignmentFinished).toBe("assignment.finished");
});

describe("session agent role compatibility", () => {
  test.each(["delegate", "subagent"])("active lookup reads a stored %s role without rewriting it", async (storedRole) => {
    const stored = binding(storedRole);
    let where: unknown;
    const repo = new MikroSessionAgentRepository(unitOf({ one: async (_entity: unknown, filter: unknown) => { where = filter; return stored; } }));
    const found = await repo.active("child", AgentRole.Subagent);
    expect(where).toEqual({ sessionId: "child", endedAt: null, role: { $in: [AgentRole.Subagent, "delegate"] } });
    expect(found).toEqual({ ...stored, role: AgentRole.Subagent });
    expect(stored.role as string).toBe(storedRole);
  });

  test.each(["delegate", "subagent", "primary"])("new %s bindings write the canonical role", async (role) => {
    let saved: unknown;
    const repo = new MikroSessionAgentRepository(unitOf({ insert: async (_entity: unknown, row: unknown) => { saved = row; } }));
    await repo.add(binding(role));
    expect(saved).toEqual({ ...binding(role), role: role === "primary" ? AgentRole.Primary : AgentRole.Subagent });
  });

  test("history normalizes roles and preserves chronology and the primary lookup", async () => {
    const older = { ...binding("delegate"), id: "old", boundAt: null, endedAt: at };
    const newer = binding("primary");
    const repo = new MikroSessionAgentRepository(unitOf({
      rows: async () => [older, newer],
      one: async (_entity: unknown, where: unknown) => { expect(where).toEqual({ sessionId: "child", role: AgentRole.Primary, endedAt: null }); return null; },
    }));
    expect(await repo.history("child")).toEqual([newer, { ...older, role: AgentRole.Subagent }]);
    expect(await repo.active("child", AgentRole.Primary)).toBeNull();
  });
});

const event = (type: string): BusEvent => ({ seq: 17, id: "event", type, source: "harness", subject: "child", time: at.toISOString(), data: { job_id: "job" } });

describe("assignment event replay", () => {
  test.each([
    ["delegate.started", "assignment.started"],
    ["delegate.finished", "assignment.finished"],
  ])("%s retains its historical envelope when interpreted as %s", async (legacy, current) => {
    const stored = event(legacy);
    const repo = new MikroEventLog(unitOf({ one: async () => stored, rows: async () => [stored] }));
    expect(await repo.get("event")).toEqual(stored);
    expect(await repo.read(16, 1)).toEqual([stored]);
    expect(assignmentEventTypeOf(stored.type)).toBe(current);
    expect(stored.type).toBe(legacy);
  });

  test.each(["delegate.finished", "assignment.finished"])("a %s filter includes both stored names", async (type) => {
    const repo = new MikroEventLog(unitOf({ rows: async (_entity: unknown, where: unknown, options: unknown) => {
      expect(where).toEqual({ seq: { $gt: 16 }, type: { $in: ["delegate.finished", EventType.AssignmentFinished] } });
      expect(options).toEqual({ orderBy: { seq: "asc" }, limit: 1 });
      return [event("assignment.finished")];
    } }));
    expect((await repo.read(16, 1, [type]))[0]?.type).toBe("assignment.finished");
  });

  test("empty replay filters stay empty and missing events stay missing", async () => {
    const repo = new MikroEventLog(unitOf({ one: async () => null, rows: async (_entity: unknown, where: unknown) => {
      expect(where).toEqual({ seq: { $gt: 0 }, type: { $in: [] } }); return [];
    } }));
    expect(await repo.get("missing")).toBeNull();
    expect(await repo.read(0, 10, [])).toEqual([]);
  });

  test.each(["delegate.finished", "assignment.finished", "job.finished"])("new %s events use canonical storage names", async (type) => {
    let inserted: unknown;
    const repo = new MikroEventLog(unitOf({ dialect: "sqlite", use: async (run: (em: object) => unknown) => run({ insert: async (_entity: unknown, row: unknown) => { inserted = row; return 18; } }) }));
    const { seq: _, ...input } = event(type);
    const current = type === "delegate.finished" ? EventType.AssignmentFinished : type;
    expect(await repo.append(input)).toEqual({ ...input, type: current, seq: 18 });
    expect(inserted).toEqual({ ...input, type: current });
  });
});

test.each([AiJobState.Succeeded, AiJobState.Canceled, AiJobState.Failed, AiJobState.Lost])("child job %s emits assignment events once through the transactional path", async (state) => {
  let job = newSessionJob({ id: "job", sessionId: "parent", turnId: "turn", callId: "call", tool: "agent_start", startedAt: at, childSessionId: "child" });
  const appended: { type: string; data: unknown }[] = [];
  const afterCommit: unknown[] = [];
  const repo = new MikroSessionJobRepository(unitOf({
    dialect: "sqlite", now: () => at, insert: async () => {}, remember: (_kind: string, _id: string, value: unknown) => value,
    refresh: () => {}, one: async () => job, rows: async () => [{ tenant: "default", ownerId: "ann" }],
    race: async (_entity: unknown, _where: unknown, update: object) => {
      if (job.state !== AiJobState.Running) return 0;
      job = { ...job, ...update }; return 1;
    },
    use: async (run: (em: object) => unknown) => run({ insert: async (_entity: unknown, row: { type: string; data: unknown }) => { appended.push(row); return appended.length; } }),
    afterCommit: (callback: unknown) => afterCommit.push(callback),
  }));
  await repo.add(job);
  expect(await repo.finish("job", { state, at })).toBe(true);
  expect(await repo.finish("job", { state, at })).toBe(false);
  expect(appended.map(row => row.type)).toEqual([EventType.JobStarted, EventType.AssignmentStarted, state === AiJobState.Succeeded || state === AiJobState.Canceled ? EventType.JobFinished : EventType.JobFailed, EventType.AssignmentFinished]);
  expect(appended[3]?.data).toEqual({ session_id: "child", parent_session_id: "parent", job_id: "job", status: state, tenant: "default", owner_id: "ann" });
  expect(afterCommit).toHaveLength(4);
});

test.each([
  { delegate: "builder", delegated_by_call: "call", origin_session_id: "parent" },
  { assignment: "builder", assigned_by_call: "call", origin_session_id: "parent" },
])("turn metadata round trips without losing legacy or current keys: %j", async (metadata) => {
  const turn = newSessionTurn({ id: "turn", sessionId: "child", originTimelineId: "timeline", depth: 0, state: SessionTurnState.Pending, metadata });
  let stored: unknown;
  const repo = new MikroSessionTurnRepository(unitOf({
    insert: async (_entity: unknown, row: unknown) => { stored = row; }, one: async () => stored,
    remember: (_kind: string, _id: string, value: unknown) => value,
    update: async (_entity: unknown, _where: unknown, columns: { metadata: unknown }) => { expect(columns.metadata).toEqual(metadata); },
  }));
  await repo.add(turn);
  expect((await repo.get("turn"))?.metadata).toEqual(metadata);
  await repo.save(turn);
});

