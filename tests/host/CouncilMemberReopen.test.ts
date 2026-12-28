import { expect, test } from "bun:test";

import "../../packages/host/src/PluginBindings";

import { AiCallerSchema } from "@agent-harness/core";
import { CouncilRunner, MemberStatus, RunPhase } from "@agent-harness/plugin-council";
import type { CouncilPort, CouncilSessionRoster, MemberOutcome } from "@agent-harness/plugin-council";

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

const origin = { sessionId: "origin", timelineId: "t1", turnId: "turn-1", caller };
const settled = (text: string): MemberOutcome => ({ kind: "settled", result: { status: MemberStatus.Completed, reply: { text } } });
const roster: CouncilSessionRoster = {
  members: [{ kind: "agent", agentId: "a" }, { kind: "agent", agentId: "b" }], chair: { kind: "agent", agentId: "chair" }, minimumReplies: 2,
} as CouncilSessionRoster;

/** A live council turn: member 0 fails, member 1 waits on `slow`; the chair brief is recorded. */
function liveRun() {
  const runs = collection();
  const slow = Promise.withResolvers<{ text: string }>();
  const chairBriefs: string[] = [];
  const port = {
    prepare: async () => ({ origin, context: "", model: "fake:scripted", sessionType: "council" }),
    invoke: async (input: { callId: string; onSession?: (id: string) => void }) => {
      input.onSession?.(`child-${input.callId.at(-1)}`);
      if (input.callId.endsWith(":member:0")) throw new Error("model does not support tools");
      return await slow.promise;
    },
  } as unknown as CouncilPort;
  const runner = new CouncilRunner({} as never, runs as never, () => () => undefined);
  const turn = runner.runTurn(port, { sessionId: "origin", caller, focus: "Which one?", turnId: "turn-1" }, new AbortController().signal, {
    roster, execute: async (reports) => { chairBriefs.push(reports); return { text: "The council answer." }; },
  });
  const join = () => [...runs.rows.values()][0]?.data as { phase: string; members: { status: string; sessionId?: string }[] } | undefined;
  const id = async () => { await until(() => runs.rows.size === 1); return [...runs.rows.keys()][0]!; };
  return { runner, turn, slow, join, chairBriefs, id, runs };
}

async function until(ok: () => boolean) {
  const end = Date.now() + 5_000;
  while (!ok() && Date.now() < end) await Bun.sleep(10);
  expect(ok()).toBe(true);
}

test("a join waits for a failed member that runs again, then hands over to the chair", async () => {
  const { runner, turn, slow, join, chairBriefs, id } = liveRun();
  const runId = await id();
  await until(() => join()?.members?.[0]?.status === MemberStatus.Failed);
  expect(join()!.members.map((member) => member.sessionId)).toEqual(["child-0", "child-1"]);
  await runner.reconcileMember({ sessionId: "origin", runId, index: 0, outcome: { kind: "working" } });
  expect(join()!.members[0]!.status).toBe(MemberStatus.Pending);

  slow.resolve({ text: "Yes" });
  await until(() => join()!.members[1]?.status === MemberStatus.Completed);
  expect(join()!.phase).toBe(RunPhase.Waiting);

  await runner.reconcileMember({ sessionId: "origin", runId, index: 0, outcome: settled("Maybe") });
  expect(await turn).toMatchObject({ answer: "The council answer." });
  expect(join()!.phase).toBe(RunPhase.HandedOver);
  expect(chairBriefs).toHaveLength(1);
  expect(JSON.parse(chairBriefs[0]!).reports.map((report: { reply?: string }) => report.reply)).toEqual(["Maybe", "Yes"]);
});

test("a quorum miss fails the turn and keeps the replies", async () => {
  const { runner, turn, slow, join, id } = liveRun();
  const runId = await id();
  await until(() => join()?.members?.[0]?.status === MemberStatus.Failed);
  slow.reject(new Error("boom"));
  await expect(turn).rejects.toThrow("could not complete");
  expect(join()!.phase).toBe(RunPhase.Failed);
  expect(join()!.members.map((member) => member.status)).toEqual([MemberStatus.Failed, MemberStatus.Failed]);
  await runner.reconcileMember({ sessionId: "origin", runId, index: 0, outcome: { kind: "working" } });
  expect(join()!.phase).toBe(RunPhase.Failed);
});

test("an event of an older turn is ignored", async () => {
  const { runner, turn, slow, join, id } = liveRun();
  const runId = await id();
  await until(() => join()?.members?.[0]?.status === MemberStatus.Failed);
  await runner.reconcileMember({ sessionId: "origin", runId, index: 0, outcome: { kind: "working" }, turnId: "older-turn" });
  expect(join()!.members[0]!.status).toBe(MemberStatus.Failed);
  await runner.reconcileMember({ sessionId: "origin", runId, index: 0, outcome: settled("Late"), turnId: "older-turn" });
  expect(join()!.members[0]!.status).toBe(MemberStatus.Failed);
  await runner.reconcileMember({ sessionId: "origin", runId, index: 0, outcome: { kind: "working" } });
  await runner.reconcileMember({ sessionId: "origin", runId, index: 0, outcome: settled("Now") });
  slow.resolve({ text: "Yes" });
  expect(await turn).toMatchObject({ answer: "The council answer." });
});

test("a stored join that is not live is left alone by a member's own session", async () => {
  const runs = collection();
  const stored = { id: "run-1", turnId: "turn-1", phase: RunPhase.Failed, members: [], minimumReplies: 1, focus: "Which one?", preset: { minimumReplies: 1, members: [] }, brief: { origin, context: "", model: "m" } };
  await runs.create(stored, { id: "run-1" });
  const runner = new CouncilRunner({} as never, runs as never, () => () => undefined);
  await runner.reconcileMember({ sessionId: "origin", runId: "run-1", index: 0, outcome: settled("Late") });
  expect(runs.rows.get("run-1")!.version).toBe(1);
});
