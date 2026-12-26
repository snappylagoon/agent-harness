import { describe, expect, test } from "bun:test";

import { MemberStatus, RunEventKind, RunPhase, readJoin, stepJoin } from "@agent-harness/plugin-council";
import type { CouncilRun, JoinMember, MemberOutcome, RunEvent, Settled } from "@agent-harness/plugin-council";

const TURN = "turn-1";
const done = (text: string): Settled => ({ status: MemberStatus.Completed, reply: { text } });
const failed: Settled = { status: MemberStatus.Failed, reason: "no" };
const settled = (result: Settled): MemberOutcome => ({ kind: "settled", result });
const working: MemberOutcome = { kind: "working" };
const member = (index: number, status: JoinMember["status"], extra: Partial<JoinMember> = {}): JoinMember => ({ index, status, ...extra });

function join(phase: CouncilRun["phase"], members: readonly JoinMember[], minimumReplies = 2): CouncilRun {
  return {
    id: "run-1", turnId: TURN, phase, members, minimumReplies, wrapUpSeconds: 300, readOnly: false, isolation: "shared",
    preset: { name: "p", members: [], count: members.length, chair: "c", instructions: "", minimumReplies },
    focus: "Which one?", brief: { context: "" },
  } as unknown as CouncilRun;
}
const observed = (index: number, outcome: MemberOutcome, turnId = TURN): RunEvent => ({ kind: RunEventKind.MemberObserved, turnId, index, outcome });
const pending2 = [member(0, MemberStatus.Pending), member(1, MemberStatus.Pending)];

describe("stepJoin transitions", () => {
  const rows: { name: string; from: CouncilRun; event: RunEvent; phase: CouncilRun["phase"]; statuses: JoinMember["status"][] }[] = [
    { name: "fanning_out + members created -> waiting", from: join(RunPhase.FanningOut, pending2), event: { kind: RunEventKind.MembersCreated, turnId: TURN, sessionIds: ["s0", "s1"] }, phase: RunPhase.Waiting, statuses: ["pending", "pending"] },
    { name: "fanning_out keeps a member that settled early, then hands over when created", from: join(RunPhase.FanningOut, [member(0, MemberStatus.Completed), member(1, MemberStatus.Completed)]), event: { kind: RunEventKind.MembersCreated, turnId: TURN, sessionIds: ["s0", "s1"] }, phase: RunPhase.HandedOver, statuses: ["completed", "completed"] },
    { name: "fanning_out + observed settled stays fanning_out", from: join(RunPhase.FanningOut, pending2), event: observed(0, settled(done("a"))), phase: RunPhase.FanningOut, statuses: ["completed", "pending"] },
    { name: "waiting + one settled, one working -> waiting", from: join(RunPhase.Waiting, pending2), event: observed(0, settled(done("a"))), phase: RunPhase.Waiting, statuses: ["completed", "pending"] },
    { name: "waiting + quorum met, none working -> handed_over", from: join(RunPhase.Waiting, [member(0, MemberStatus.Completed), member(1, MemberStatus.Pending)]), event: observed(1, settled(done("b"))), phase: RunPhase.HandedOver, statuses: ["completed", "completed"] },
    { name: "waiting + all settled, quorum missed -> failed, replies kept", from: join(RunPhase.Waiting, [member(0, MemberStatus.Completed, { reply: { text: "a" } }), member(1, MemberStatus.Pending)]), event: observed(1, settled(failed)), phase: RunPhase.Failed, statuses: ["completed", "failed"] },
    { name: "waiting + failed member runs again -> waiting, member pending", from: join(RunPhase.Waiting, [member(0, MemberStatus.Failed), member(1, MemberStatus.Pending)]), event: observed(0, working), phase: RunPhase.Waiting, statuses: ["pending", "pending"] },
    { name: "waiting + completed member regenerates -> waiting, member pending", from: join(RunPhase.Waiting, [member(0, MemberStatus.Completed), member(1, MemberStatus.Pending)]), event: observed(0, working), phase: RunPhase.Waiting, statuses: ["pending", "pending"] },
    { name: "failed (quorum) + failed member runs again -> waiting", from: join(RunPhase.Failed, [member(0, MemberStatus.Completed), member(1, MemberStatus.TimedOut)]), event: observed(1, working), phase: RunPhase.Waiting, statuses: ["completed", "pending"] },
    { name: "canceled while waiting -> canceled, pending members canceled", from: join(RunPhase.Waiting, [member(0, MemberStatus.Completed), member(1, MemberStatus.Pending)]), event: { kind: RunEventKind.TurnCanceled, turnId: TURN }, phase: RunPhase.Canceled, statuses: ["completed", "canceled"] },
    { name: "canceled while fanning_out -> canceled", from: join(RunPhase.FanningOut, pending2), event: { kind: RunEventKind.TurnCanceled, turnId: TURN }, phase: RunPhase.Canceled, statuses: ["canceled", "canceled"] },
    { name: "wrap-up due keeps waiting and members pending", from: join(RunPhase.Waiting, pending2), event: { kind: RunEventKind.WrapUpDue, turnId: TURN }, phase: RunPhase.Waiting, statuses: ["pending", "pending"] },
  ];
  test.each(rows)("$name", ({ from, event, phase, statuses }) => {
    const next = stepJoin(from, event);
    expect(next.phase).toBe(phase);
    expect(next.members.map((one) => one.status)).toEqual(statuses);
  });

  test("a wrap-up marks the join once", () => {
    const first = stepJoin(join(RunPhase.Waiting, pending2), { kind: RunEventKind.WrapUpDue, turnId: TURN });
    expect(first.wrapUpDue).toBe(true);
    expect(stepJoin(first, { kind: RunEventKind.WrapUpDue, turnId: TURN })).toBe(first);
  });

  test("a failed quorum keeps the reply text", () => {
    const next = stepJoin(join(RunPhase.Waiting, [member(0, MemberStatus.Completed, { reply: { text: "kept" } }), member(1, MemberStatus.Pending)]), observed(1, settled(failed)));
    expect(next.members[0]!.reply?.text).toBe("kept");
  });

  const ignored: { name: string; from: CouncilRun; event: RunEvent }[] = [
    { name: "a stale turnId: observed", from: join(RunPhase.Waiting, pending2), event: observed(0, settled(done("a")), "old-turn") },
    { name: "a stale turnId: canceled", from: join(RunPhase.Waiting, pending2), event: { kind: RunEventKind.TurnCanceled, turnId: "old-turn" } },
    { name: "a stale turnId: wrap-up", from: join(RunPhase.Waiting, pending2), event: { kind: RunEventKind.WrapUpDue, turnId: "old-turn" } },
    { name: "handed_over ignores cancel", from: join(RunPhase.HandedOver, [member(0, MemberStatus.Completed)]), event: { kind: RunEventKind.TurnCanceled, turnId: TURN } },
    { name: "handed_over ignores a restart", from: join(RunPhase.HandedOver, [member(0, MemberStatus.Completed)]), event: observed(0, working) },
    { name: "canceled ignores a restart", from: join(RunPhase.Canceled, [member(0, MemberStatus.Canceled)]), event: observed(0, working) },
    { name: "failed ignores cancel", from: join(RunPhase.Failed, [member(0, MemberStatus.Failed)]), event: { kind: RunEventKind.TurnCanceled, turnId: TURN } },
    { name: "a settled member ignores a second settle", from: join(RunPhase.Waiting, [member(0, MemberStatus.Completed), member(1, MemberStatus.Pending)]), event: observed(0, settled(failed)) },
    { name: "a pending member ignores working", from: join(RunPhase.Waiting, pending2), event: observed(0, working) },
    { name: "an unknown member index", from: join(RunPhase.Waiting, pending2), event: observed(7, settled(done("a"))) },
  ];
  test.each(ignored)("ignored: $name", ({ from, event }) => {
    expect(stepJoin(from, event)).toBe(from);
  });
});

describe("readJoin of old stored runs", () => {
  const preset = { name: "p", members: [{ kind: "model", model: "m" }, { kind: "model", model: "m" }], count: 2, chair: "c", instructions: "", minimumReplies: 1 };
  const old = (state: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({ id: "old-1", preset, focus: "q", brief: { context: "", origin: { timelineId: "t", turnId: "t-9" } }, memberSessions: { 0: "s0", 1: "s1" }, state, ...extra });
  const a = done("a");
  const rows: { name: string; stored: unknown; phase: CouncilRun["phase"]; statuses: JoinMember["status"][] }[] = [
    { name: "queued", stored: old({ phase: "queued" }), phase: RunPhase.FanningOut, statuses: ["pending", "pending"] },
    { name: "deliberating", stored: old({ phase: "deliberating", members: [a, { status: "pending" }] }), phase: RunPhase.Waiting, statuses: ["completed", "pending"] },
    { name: "synthesizing", stored: old({ phase: "synthesizing", members: [a, a], attempt: 1 }), phase: RunPhase.HandedOver, statuses: ["completed", "completed"] },
    { name: "completed", stored: old({ phase: "completed", members: [a, a], answer: { text: "final" } }), phase: RunPhase.HandedOver, statuses: ["completed", "completed"] },
    { name: "failed quorum", stored: old({ phase: "failed", members: [a, failed], failure: { kind: "quorum" } }), phase: RunPhase.Failed, statuses: ["completed", "failed"] },
    { name: "failed worker_lost", stored: old({ phase: "failed", members: [], failure: { kind: "worker_lost" } }), phase: RunPhase.Failed, statuses: ["pending", "pending"] },
    { name: "canceled", stored: old({ phase: "canceled", members: [{ status: "canceled" }, { status: "canceled" }] }), phase: RunPhase.Canceled, statuses: ["canceled", "canceled"] },
  ];
  test.each(rows)("$name", ({ stored, phase, statuses }) => {
    const read = readJoin(stored);
    expect(read.phase).toBe(phase);
    expect(read.members.map((one) => one.status)).toEqual(statuses);
  });

  test("session ids, turn id and policy come from the old record", () => {
    const read = readJoin(old({ phase: "deliberating", members: [a, a] }, { mode: "background" }));
    expect(read.members.map((one) => one.sessionId)).toEqual(["s0", "s1"]);
    expect(read).toMatchObject({ turnId: "t-9", minimumReplies: 1, isolation: "shared", readOnly: false, mode: "background" });
  });

  test("the old chair answer stays as a legacy field", () => {
    expect(readJoin(old({ phase: "completed", members: [a, a], answer: { text: "final" } })).answer?.text).toBe("final");
  });

  test("a join record is returned as it is", () => {
    const record = join(RunPhase.Waiting, pending2);
    expect(readJoin(record)).toBe(record);
  });
});
