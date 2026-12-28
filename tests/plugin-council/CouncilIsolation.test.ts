import "@agent-harness/host/PluginBindings";
import { describe, expect, test } from "bun:test";
import { AiCallerSchema } from "@agent-harness/core";
import { CouncilRunner, RunPhase } from "@agent-harness/plugin-council";
import type { CouncilInvocation, CouncilPort, CouncilSessionRoster } from "@agent-harness/plugin-council";
import { MemberIsolation, MemberKind, memberIsolation, presetSchema, rosterSchema, sessionRosterSchema } from "../../plugins/council/src/Config";
import type { Member } from "../../plugins/council/src/Config";

const model = { kind: MemberKind.Model, model: "m" } as const;
const agent = { kind: MemberKind.Agent, agentId: "a" } as const;

describe("council isolation schema", () => {
  type Case = {
    readonly name: string;
    readonly member: Member;
    readonly roster: MemberIsolation | undefined;
    readonly expected: MemberIsolation;
  };
  test.each<Case>([
    { name: "default is a worktree", member: model, roster: undefined, expected: MemberIsolation.Worktree },
    { name: "roster shared", member: model, roster: MemberIsolation.Shared, expected: MemberIsolation.Shared },
    { name: "member overrides roster", member: { ...model, isolation: MemberIsolation.Worktree }, roster: MemberIsolation.Shared, expected: MemberIsolation.Worktree },
    { name: "member shared", member: { ...model, isolation: MemberIsolation.Shared }, roster: undefined, expected: MemberIsolation.Shared },
  ])("$name", ({ member, roster, expected }) => {
    expect(memberIsolation(member, roster)).toBe(expected);
  });

  test.each(["worktree", "shared"])("accepts %s", (isolation) => {
    expect(rosterSchema.parse({ members: [model], chair: model, isolation }).isolation).toBe(isolation);
    expect(sessionRosterSchema.parse({ members: [agent], chair: agent, isolation }).isolation).toBe(isolation);
  });

  test("rejects an unknown value", () => {
    expect(() => rosterSchema.parse({ members: [model], chair: model, isolation: "branch" })).toThrow();
  });

  test("an old stored preset without the field parses and reads as a worktree", () => {
    const stored = { name: "Old", members: [model], count: 1, chair: "m", instructions: "x", minimumReplies: 1 };
    const preset = presetSchema.parse(stored);
    expect(preset.isolation).toBeUndefined();
    expect(memberIsolation(preset.members[0]!, preset.isolation)).toBe(MemberIsolation.Worktree);
  });
});

type Row = { id: string; version: number; data: Record<string, unknown> };
function collection() {
  const rows = new Map<string, Row>();
  return {
    rows,
    get: async (id: string) => rows.get(id) ?? null,
    create: async (data: Record<string, unknown>, options: { id: string }) => {
      const row = { id: options.id, version: 1, data };
      rows.set(options.id, row);
      return row;
    },
    update: async (id: string, patch: Record<string, unknown>) => {
      const row = rows.get(id)!;
      const next = { ...row, version: row.version + 1, data: { ...row.data, ...patch } };
      rows.set(id, next);
      return next;
    },
  };
}

const caller = AiCallerSchema.parse({ id: "council-tester" });
const origin = { sessionId: "origin", timelineId: "t1", turnId: "turn-1", caller };
const roster = {
  members: [{ kind: "agent", agentId: "a" }, { kind: "agent", agentId: "b", isolation: "shared" }], chair: { kind: "agent", agentId: "chair" },
  isolation: "worktree", minimumReplies: 2,
} as CouncilSessionRoster;

function fixture(gate?: Promise<unknown>) {
  const invoked: CouncilInvocation[] = [];
  const released: string[] = [];
  const port = {
    prepare: async () => ({ origin, context: "", model: "fake:scripted", sessionType: "council" }),
    invoke: async (input: CouncilInvocation) => {
      invoked.push(input);
      await gate;
      return { text: "done", changedFiles: input.isolation === "worktree" ? ["src/a.ts"] : [], warning: input.isolation === "shared" ? "Shared workspace" : undefined };
    },
    release: async ({ runId }: { runId: string }) => { released.push(runId); },
  } as unknown as CouncilPort;
  const runs = collection();
  const runner = new CouncilRunner({} as never, runs as never, () => () => undefined);
  return { port, runner, runs, invoked, released };
}

describe("council isolation run", () => {
  test("resolves isolation per member, tells the chair what changed, releases once after the chair", async () => {
    const { port, runner, invoked, released } = fixture();
    const briefs: string[] = [];
    const out = await runner.runTurn(port, { sessionId: "origin", caller, focus: "Fix it", turnId: "turn-1" }, new AbortController().signal, {
      roster, execute: async (reports) => { briefs.push(reports); expect(released).toEqual([]); return { text: "merged" }; },
    });
    expect(out).toMatchObject({ answer: "merged" });
    expect(invoked.map((one) => one.isolation)).toEqual(["worktree", "shared"]);
    const reports = (JSON.parse(briefs[0]!) as { reports: Record<string, unknown>[] }).reports;
    expect(reports[0]).toMatchObject({ changed_files: ["src/a.ts"] });
    expect(reports[1]).toMatchObject({ warning: "Shared workspace" });
    expect(reports[1]).not.toHaveProperty("changed_files");
    for (let i = 0; i < 100 && released.length === 0; i++) await Bun.sleep(10);
    expect(released).toHaveLength(1);
  });

  test("a cancel releases once", async () => {
    const gate = Promise.withResolvers<void>();
    const { port, runner, runs, released } = fixture(gate.promise);
    const turn = runner.runTurn(port, { sessionId: "origin", caller, focus: "Fix it", turnId: "turn-1" }, new AbortController().signal, {
      roster, execute: async () => ({ text: "x" }),
    });
    const end = Date.now() + 5_000;
    while (runs.rows.size === 0 && Date.now() < end) await Bun.sleep(10);
    const id = [...runs.rows.keys()][0]!;
    await runner.cancel("origin", id);
    gate.resolve();
    expect(await turn).toBeNull();
    await runner.cancel("origin", id);
    expect(released).toEqual([id]);
    expect((runs.rows.get(id)!.data as { phase: string }).phase).toBe(RunPhase.Canceled);
  });
});
