import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { AiPermissionMode, BuiltinTool, builtinTools } from "@agent-harness/agent";
import type { AiPermissionSettings } from "@agent-harness/agent";
import { SelfEditChildState, SelfEditEventKind, SelfEditExecutionMode, SelfEditCommandPurpose, SelfEditPhase, newId } from "@agent-harness/core";
import type { SelfEditJob } from "@agent-harness/core";
import { trustedWorktreeGit } from "@agent-harness/plugin-projects";
import { SecretRedactor } from "@agent-harness/plugin-secrets";
import { SelfEditPreparationAdapter } from "@agent-harness/sessions/selfedit";
import { SelfEditRuns, SelfEditRunRole } from "@agent-harness/sessions/selfedit/Runs";
import type { SelfEditChildRunInput } from "@agent-harness/sessions/selfedit/Runs";
import { newSessionProject } from "@agent-harness/sessions";
import { ProjectService } from "@agent-harness/sessions/services/Projects";
import { ProjectWorkspaceService } from "@agent-harness/sessions/services/ProjectWorkspaces";
import { IssueService } from "@agent-harness/sessions/services/Issues";
import { SelfEditJobsService } from "@agent-harness/sessions/services/SelfEditJobs";
import { startTurn, executeTurn } from "@agent-harness/sessions/services/SessionTurns";
import { SessionRun } from "@agent-harness/sessions/services/Run";
import { freshEnv, ann } from "./ServicesCSupport";
import { ScriptedGenerator, answer, delegateAgent, toolCall } from "./SubAgentSupport";
import { currentSelfEditTestProcess } from "../support/SelfEditProcessSupport";

import { world, CANARY, runGit, full, cleanupSelfEditRunFixtures } from "./SelfEditRunsSupport";

afterEach(cleanupSelfEditRunFixtures);

const builderScript = (w: Pick<Awaited<ReturnType<typeof world>>, "command" | "add" | "commit">) => new ScriptedGenerator(
  toolCall(BuiltinTool.FileWrite, { input: { op: "write", path: "result.txt", content: "job-owned write" } }),
  toolCall(BuiltinTool.Bash, { id: "test", input: { command: w.command.join(" ") } }),
  toolCall(BuiltinTool.Bash, { id: "add", input: { command: w.add.join(" ") } }),
  toolCall(BuiltinTool.Bash, { id: "commit", input: { command: w.commit.join(" ") } }), answer("builder finished"),
);

test("first child write and authorized test/commit run in the job worktree, then scoped review retains source outcome", async () => {
  const w = await world(); const sourceHead = runGit(["rev-parse", "HEAD"], w.base);
  const receipt = await w.runs.prepare(w.job, w.capture);
  const editing = await w.service.get(ann, w.job.jobId);
  const script = builderScript(w);
  const old = process.env.HOST_SENTINEL; process.env.HOST_SENTINEL = "synthetic host only";
  let built;
  try { built = await w.runs.run(w.makeInput(editing, receipt, script)); } finally { if (old === undefined) delete process.env.HOST_SENTINEL; else process.env.HOST_SENTINEL = old; }
  expect(readFileSync(join(receipt.rootPath, "result.txt"), "utf8")).toBe("job-owned write");
  expect(readFileSync(join(receipt.rootPath, "process-proof.txt"), "utf8")).toBe(receipt.rootPath);
  expect(existsSync(join(w.base, "result.txt"))).toBe(false); expect(runGit(["rev-parse", "HEAD"], w.base)).toBe(sourceHead);
  expect(existsSync(receipt.env.destinationPath)).toBe(false); expect(built.sourceMerged).toBe(false);
  expect(existsSync(receipt.execution.storagePath)).toBe(true); expect(existsSync(join(w.base, "live-user.db"))).toBe(false); expect(w.asks()).toBe(0);
  const verifying = await w.service.get(ann, w.job.jobId); expect(verifying.phase).toBe(SelfEditPhase.Verifying);
  await w.service.apply({ ...verifying, eventId: newId(), expectedRevision: verifying.revision, occurredAt: w.env.clock.now().toISOString(), kind: SelfEditEventKind.GatesPassed, payload: {} }); await w.uow.commit();
  const reviewing = await w.service.get(ann, w.job.jobId);
  const reviewed = await w.runs.run(w.makeInput(reviewing, receipt, new ScriptedGenerator(toolCall(BuiltinTool.FileWrite, { input: { op: "write", path: "result.txt", content: "reviewer must not write" } }), toolCall(BuiltinTool.FileRead, { id: "read", input: { op: "read", path: "result.txt" } }), answer("reviewed exact candidate")), SelfEditRunRole.Reviewer));
  expect(reviewed.candidateSha).toBe(built.candidateSha); expect(reviewed.childSessionId).not.toBe(built.childSessionId);
  expect((await w.service.get(ann, w.job.jobId)).phase).toBe(SelfEditPhase.Reviewing);
  expect(readFileSync(join(receipt.rootPath, "result.txt"), "utf8")).toBe("job-owned write");
  expect(w.stopChecks()).toBeGreaterThan(0);
}, 180000);

test("final reviewer binds a fresh credential-free child to the exact detached merge trial", async () => {
  const w = await world(); const source = runGit(["rev-parse", "HEAD"], w.base);
  const receipt = await w.runs.prepare(w.job, w.capture);
  const built = await w.runs.run(w.makeInput(await w.service.get(ann, w.job.jobId), receipt, builderScript(w)));
  const apply = async (fact: { kind: typeof SelfEditEventKind.GatesPassed | typeof SelfEditEventKind.ReviewAccepted; payload: Record<never, never> }) => {
    const job = await w.service.get(ann, w.job.jobId); await w.service.apply({ ...fact, eventId: newId(), jobId: job.jobId, attempt: job.attempt, expectedRevision: job.revision, leaseGeneration: job.leaseGeneration, occurredAt: w.env.clock.now().toISOString() }); await w.uow.commit();
  };
  await apply({ kind: SelfEditEventKind.GatesPassed, payload: {} });
  const candidateReview = await w.runs.run(w.makeInput(await w.service.get(ann, w.job.jobId), receipt, new ScriptedGenerator(answer("candidate review fixture")), SelfEditRunRole.Reviewer));
  await apply({ kind: SelfEditEventKind.ReviewAccepted, payload: {} });
  const integrating = await w.service.get(ann, w.job.jobId);
  const workspaceId = `${integrating.jobId}-${integrating.attempt}`, slot = join(w.capture.workspacesRoot, workspaceId), trial = join(slot, w.capture.repoName);
  mkdirSync(slot); runGit(["worktree", "add", "--detach", trial, built.candidateSha], w.base);
  const trialWorkspace = { workspaceId, rootPath: trial, branch: null, receiptId: "synthetic-trial-receipt" } as const;
  await w.service.apply({ jobId: integrating.jobId, attempt: integrating.attempt, expectedRevision: integrating.revision, leaseGeneration: integrating.leaseGeneration, eventId: newId(), occurredAt: w.env.clock.now().toISOString(), kind: SelfEditEventKind.IntegrationCommitted,
    payload: { integrationBaseSha: w.capture.capturedBaseSha, mergeSha: built.candidateSha, treeSha: runGit(["rev-parse", `${built.candidateSha}^{tree}`], w.base), trialWorkspace } }); await w.uow.commit();
  const review = w.makeInput(await w.service.get(ann, w.job.jobId), receipt, new ScriptedGenerator(toolCall(BuiltinTool.FileRead, { input: { op: "read", path: "result.txt" } }), answer("final merge review fixture")), SelfEditRunRole.Reviewer);
  if (review.role !== SelfEditRunRole.Reviewer) throw new Error("fixture role mismatch");
  const result = await w.runs.run({ ...review, workspace: trialWorkspace });
  expect(result.childSessionId).not.toBe(candidateReview.childSessionId); expect(result.candidateSha).toBe(built.candidateSha);
  expect(runGit(["rev-parse", "HEAD"], w.base)).toBe(source);
  expect(existsSync(join(slot, "storage"))).toBe(false); expect(existsSync(join(trial, ".env"))).toBe(false);
  const proving = await w.service.get(ann, w.job.jobId);
  expect(proving.phase).toBe(SelfEditPhase.Proving);
  if (proving.phase === SelfEditPhase.Proving) expect(proving.finalReviewer).toMatchObject({ state: SelfEditChildState.Bound, binding: { childSessionId: result.childSessionId, workspaceId } });
}, 180000);

test("synthetic credential output is quarantined before model requests and durable tool output", async () => {
  const w = await world({ leak: true }); const receipt = await w.runs.prepare(w.job, w.capture); const job = await w.service.get(ann, w.job.jobId);
  const script = new ScriptedGenerator(toolCall(BuiltinTool.Bash, { input: { command: w.command.join(" ") } }), answer("done"));
  await expect(w.runs.run(w.makeInput(job, receipt, script))).rejects.toThrow("reconciliation");
  expect(JSON.stringify(script.requests)).not.toContain(CANARY);
  expect(JSON.stringify(script.requests)).not.toContain(Buffer.from(CANARY).toString("base64"));
  const children = await w.uow.sessions.childrenOf(w.session.id);
  for (const child of children) {
    for (const timeline of await w.uow.timelines.ofSession(child.id)) {
      const turns = await w.uow.turns.onTimeline(timeline.id);
      expect(JSON.stringify(await w.uow.messages.ofTurns(turns.map(turn => turn.id)))).not.toContain(CANARY);
    }
  }
  expect((await w.service.get(ann, job.jobId)).phase).toBe(SelfEditPhase.Blocked);
}, 180000);

test("unavailable enforced-loopback mode refuses before request validation and worktree effects", async () => {
  const w = await world({ mode: SelfEditExecutionMode.EnforcedLoopback });
  await expect(w.runs.prepare(w.job, w.capture)).rejects.toThrow("available execution boundary");
  expect((await w.service.get(ann, w.job.jobId)).phase).toBe(SelfEditPhase.Requested);
  expect(existsSync(join(w.capture.workspacesRoot, `selfedit-${w.job.jobId}`))).toBe(false);
}, 20000);

test.each([
  { name: "manual", parent: { mode: AiPermissionMode.Manual }, tool: BuiltinTool.FileWrite },
  { name: "explicit file deny", parent: { ...full, deny: [BuiltinTool.FileWrite] }, tool: BuiltinTool.FileWrite },
  { name: "explicit command deny", parent: { ...full, denyCommands: ["bun*"] }, tool: BuiltinTool.Bash },
])("canonical execution authorization does not widen parent $name", async ({ parent, tool }) => {
  const w = await world({ parent }); const receipt = await w.runs.prepare(w.job, w.capture); const job = await w.service.get(ann, w.job.jobId);
  const input = tool === BuiltinTool.Bash ? { command: w.command.join(" ") } : { path: "result.txt", content: "must not write" };
  await expect(w.runs.run(w.makeInput(job, receipt, new ScriptedGenerator(toolCall(tool, { input }), answer("done"))))).rejects.toThrow();
  expect(existsSync(join(receipt.rootPath, "result.txt"))).toBe(false); expect(existsSync(join(receipt.rootPath, "process-proof.txt"))).toBe(false);
  if (parent.mode === AiPermissionMode.Manual) expect(w.asks()).toBe(1);
}, 180000);

test("attempt/revision/generation fences refuse before creating any child", async () => {
  const w = await world(); const receipt = await w.runs.prepare(w.job, w.capture); const job = await w.service.get(ann, w.job.jobId);
  for (const field of ["attempt", "revision", "leaseGeneration"] as const) {
    const input = w.makeInput(job, receipt, new ScriptedGenerator(answer("unused")));
    await expect(w.runs.run({ ...input, fence: { ...job, [field]: job[field] + 1 } })).rejects.toThrow("Stale");
  }
  expect(await w.uow.sessions.childrenOf(w.session.id)).toHaveLength(0);
}, 180000);

test.each([true, false])("cancellation verifies only after consumer stop proof: %s", async stopped => {
  let w: Awaited<ReturnType<typeof world>>;
  w = await world({ stopConfirmed: stopped, onBeforeExecute: async bound => {
    await w.service.cancel(ann, { jobId: bound.jobId, commandId: "cancel-fixture", expectedRevision: bound.revision }); await w.uow.commit(); w.notify();
  } });
  const receipt = await w.runs.prepare(w.job, w.capture); const job = await w.service.get(ann, w.job.jobId);
  await expect(w.runs.run(w.makeInput(job, receipt, new ScriptedGenerator(toolCall(BuiltinTool.FileWrite, { input: { op: "write", path: "late.txt", content: "must not write" } }), answer("done"))))).rejects.toThrow();
  expect((await w.service.get(ann, w.job.jobId)).phase).toBe(stopped ? SelfEditPhase.Cancelled : SelfEditPhase.Cancelling);
  expect(existsSync(join(receipt.rootPath, "late.txt"))).toBe(false); expect(w.stopChecks()).toBeGreaterThan(0);
}, 180000);

test("duplicate concurrent child requests reserve one durable child slot", async () => {
  const w = await world(); const receipt = await w.runs.prepare(w.job, w.capture); const job = await w.service.get(ann, w.job.jobId);
  const input = w.makeInput(job, receipt, new ScriptedGenerator(answer("no candidate")));
  const results = await Promise.allSettled([w.runs.run(input), w.runs.run({ ...input, delegate: { ...input.delegate, callId: newId() } })]);
  expect(results.every(result => result.status === "rejected")).toBe(true);
  expect(await w.uow.sessions.childrenOf(w.session.id)).toHaveLength(1);
}, 180000);

test("committed job cancellation stops a real command and its descendant before cleanup verification", async () => {
  const w = await world({ longRunning: true }); const receipt = await w.runs.prepare(w.job, w.capture); const job = await w.service.get(ann, w.job.jobId);
  const result = w.runs.run(w.makeInput(job, receipt, new ScriptedGenerator(toolCall(BuiltinTool.Bash, { input: { command: w.command.join(" ") } }), answer("must not finish")))).then(() => "unexpected success", (error: Error) => error.message);
  const until = Date.now() + 20000;
  while (!existsSync(join(receipt.rootPath, "process-proof.txt")) && Date.now() < until) await Bun.sleep(20);
  expect(existsSync(join(receipt.rootPath, "process-proof.txt"))).toBe(true);
  const active = await w.service.get(ann, job.jobId); expect(active.phase).toBe(SelfEditPhase.Editing);
  await w.service.cancel(ann, { jobId: job.jobId, commandId: "active-cancel", expectedRevision: active.revision }); await w.uow.commit(); w.notify();
  expect(await result).toContain("reconciliation");
  expect((await w.service.get(ann, job.jobId)).phase).toBe(SelfEditPhase.Cancelled);
  const pid = Number(readFileSync(join(receipt.rootPath, "descendant.pid"), "utf8")); let alive = true; try { process.kill(pid, 0); } catch { alive = false; }
  expect(alive).toBe(false); expect(w.stopChecks()).toBeGreaterThan(0);
}, 180000);
