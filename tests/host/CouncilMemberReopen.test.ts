import { expect, test } from "bun:test";

import { AiCallerSchema } from "@agent-harness/core";
import { CouncilRunner, CouncilRunMode, DeliveryState, MemberStatus, RunPhase, builtInPreset } from "@agent-harness/plugin-council";
import type { CouncilPort } from "@agent-harness/plugin-council";

const caller = AiCallerSchema.parse({ id: "council-tester" });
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

const origin = { sessionId: "origin", timelineId: "t1", turnId: null, caller };
const reply = (text: string) => ({ status: MemberStatus.Completed, reply: { text } }) as const;
const failed = { status: MemberStatus.Failed, reason: "No reply" } as const;

function storedRun(members: readonly object[]) {
  const preset = { ...builtInPreset("ask", "fake:scripted"), count: members.length, minimumReplies: 2 };
  return {
    id: "run-1", preset, mode: CouncilRunMode.Background, focus: "Which one?", contextSource: "explicit",
    brief: { origin, context: "", model: "fake:scripted" }, startedAt: 1,
    state: { phase: RunPhase.Deliberating, members },
  };
}

function setup(members: readonly object[]) {
  const runs = collection();
  void runs.create(storedRun(members), { id: "run-1" });
  const delivered: string[] = [];
  const port = {
    coordinate: async (_input: unknown, prepare: (parent: typeof origin) => Promise<string>) => { await prepare(origin); return { text: "The council answer." }; },
    deliver: async (input: { answer: string }) => { delivered.push(input.answer); },
  } as unknown as CouncilPort;
  const runner = new CouncilRunner({} as never, runs as never, () => () => undefined);
  const state = () => runs.rows.get("run-1")!.data["state"] as { phase: string; members: { status: string }[] };
  return { runner, port, state, delivered };
}

test("a failed member whose own session runs again is working again, then settles into the run", async () => {
  const { runner, port, state } = setup([reply("Yes"), failed, { status: MemberStatus.Pending }]);
  await runner.reconcileMember(port, { sessionId: "origin", runId: "run-1", index: 1, outcome: { kind: "working" } });
  expect(state().members.map((member) => member.status)).toEqual([MemberStatus.Completed, MemberStatus.Pending, MemberStatus.Pending]);
  await runner.reconcileMember(port, { sessionId: "origin", runId: "run-1", index: 1, outcome: { kind: "settled", result: { status: MemberStatus.Completed, reply: { text: "Maybe" } } } });
  expect(state().members.map((member) => member.status)).toEqual([MemberStatus.Completed, MemberStatus.Completed, MemberStatus.Pending]);
  expect(state().phase).toBe(RunPhase.Deliberating);
});

test("a run that missed its quorum goes on to the chair once the member it lost settles", async () => {
  const { runner, port, state, delivered } = setup([reply("Yes"), failed]);
  Object.assign(state(), { phase: RunPhase.Failed, failure: { kind: "quorum" } });
  await runner.reconcileMember(port, { sessionId: "origin", runId: "run-1", index: 1, outcome: { kind: "working" } });
  expect(state().phase).toBe(RunPhase.Deliberating);
  await runner.reconcileMember(port, { sessionId: "origin", runId: "run-1", index: 1, outcome: { kind: "settled", result: { status: MemberStatus.Completed, reply: { text: "Maybe" } } } });
  const deadline = Date.now() + 5_000;
  while (state().phase !== RunPhase.Completed && Date.now() < deadline) await Bun.sleep(20);
  expect(state().phase).toBe(RunPhase.Completed);
  expect(delivered).toEqual(["The council answer."]);
  expect((runner as unknown as { runs: { rows: Map<string, Row> } }).runs.rows.get("run-1")!.data["state"]).toMatchObject({ delivery: DeliveryState.Delivered });
});

test("a live run waits for a failed member that runs again instead of giving up on it", async () => {
  const runs = collection();
  const slow = Promise.withResolvers<{ text: string }>();
  const port = {
    prepare: async () => ({ origin, context: "", model: "fake:scripted", sessionType: "chat" }),
    invoke: async (input: { callId: string }) => {
      if (input.callId.endsWith(":member:0")) throw new Error("model does not support tools");
      return await slow.promise;
    },
    coordinate: async (_input: unknown, prepare: (parent: typeof origin) => Promise<string>) => { await prepare(origin); return { text: "The council answer." }; },
    deliver: async () => undefined,
  } as unknown as CouncilPort;
  const runner = new CouncilRunner({ get: async () => null } as never, runs as never, () => () => undefined);
  const id = await runner.start(port, { sessionId: "origin", caller, focus: "Which one?", count: 2, presetId: "ask" });
  const state = () => runs.rows.get(id)!.data["state"] as { phase: string; members: { status: string }[] };
  const until = async (ok: () => boolean) => { const end = Date.now() + 5_000; while (!ok() && Date.now() < end) await Bun.sleep(10); expect(ok()).toBe(true); };

  await until(() => state().members?.[0]?.status === MemberStatus.Failed);
  await runner.reconcileMember(port, { sessionId: "origin", runId: id, index: 0, outcome: { kind: "working" } });
  expect(state().members[0]!.status).toBe(MemberStatus.Pending);

  slow.resolve({ text: "Yes" });
  await until(() => state().members[1]?.status === MemberStatus.Completed);
  expect(state().phase).toBe(RunPhase.Deliberating);

  await runner.reconcileMember(port, { sessionId: "origin", runId: id, index: 0, outcome: { kind: "settled", result: { status: MemberStatus.Completed, reply: { text: "Maybe" } } } });
  await until(() => state().phase === RunPhase.Completed);
});
