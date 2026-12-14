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

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
const CANARY = "synthetic_self_edit_credential_8462";
const full = { mode: AiPermissionMode.Bypass };
const runGit = trustedWorktreeGit();

async function world(options: { leak?: boolean; longRunning?: boolean; mode?: SelfEditExecutionMode; parent?: AiPermissionSettings; stopConfirmed?: boolean; onBeforeExecute?: (job: SelfEditJob) => Promise<void> } = {}) {
  const root = mkdtempSync(join(tmpdir(), "selfedit-runs-")); roots.push(root);
  const base = join(root, "repo"); mkdirSync(base);
  runGit(["init", "-qb", "main"], base); runGit(["config", "user.name", "synthetic"], base); runGit(["config", "user.email", "synthetic@example.test"], base);
  writeFileSync(join(base, ".gitignore"), ".env\nnode_modules\n");
  writeFileSync(join(base, "fixture.ts"), `import{writeFileSync}from"node:fs";import{spawn}from"node:child_process";import{bootHarness,loadPluginsConfig}from"@agent-harness/kernel";if(process.env.HOST_SENTINEL)throw Error("inherited");if(process.env.UNPERMITTED)throw Error("unpermitted");if(!process.env.BUILD_CREDENTIAL)throw Error("missing");if(process.env.AGENT_HARNESS_PROVIDER!=="fake")throw Error("provider");const c=loadPluginsConfig(process.env.AGENT_HARNESS_PLUGINS!);if(!String(c.plugins[0]?.options?.url).includes("storage"))throw Error("storage");const kernel=await bootHarness(c);if(JSON.stringify(kernel.root.providers.ids())!==JSON.stringify(["fake"]))throw Error("provider registry");await kernel.dispose();${options.longRunning ? 'const child=spawn(process.execPath,["--no-env-file","-e","setInterval(()=>{},1000)"],{stdio:"ignore",detached:true});writeFileSync("descendant.pid",String(child.pid));child.unref();setInterval(()=>{},1000);' : ''}writeFileSync("process-proof.txt",process.cwd());${options.leak ? 'const encoded=Buffer.from(process.env.BUILD_CREDENTIAL!).toString("base64");process.stdout.write(encoded.slice(0,9));setTimeout(()=>process.stdout.write(encoded.slice(9)),20);' : 'console.log("fixture passed");'}`);
  runGit(["add", "."], base); runGit(["commit", "-qm", "fixture"], base);
  writeFileSync(join(base, ".env"), `BUILD_CREDENTIAL=${CANARY}\nUNPERMITTED=synthetic_unpermitted_757\nAGENT_HARNESS_STORAGE_URL=libsql:live-user.db\nAGENT_HARNESS_PROVIDER=live\n`);
  const w = await freshEnv(new ScriptedGenerator(answer("lead")), { settings: { permissions: options.parent ?? full } });
  const env = { ...w.env, redactor: new SecretRedactor() };
  const projects = new ProjectService({ uow: w.uow, clock: w.clock, base: join(root, "projects"), tenant: "default", access: env.access });
  const { project } = await projects.create(ann, { name: "Synthetic", repos: [base] });
  await w.uow.sessionProjects.bind(newSessionProject({ sessionId: w.session.id, projectId: project.id }));
  const { issue } = await new IssueService({ uow: w.uow, clock: w.clock, tenant: "default", access: env.access }).create(ann, { sessionId: w.session.id, title: "Synthetic self edit" });
  const parentTurn = (await startTurn(env, { caller: ann, sessionId: w.session.id, message: "synthetic parent" })).turn;
  await w.uow.commit();
  const workspaces = new ProjectWorkspaceService({ uow: w.uow, projects, access: env.access, clock: w.clock, tenant: "default" });
  let stopped = true;
  const adapter = new SelfEditPreparationAdapter({
    exclusive: async (_job, fn) => fn(), consumersStopped: async () => stopped,
    resolveWorkspace: (id, repo) => workspaces.resolveGitWorkspace(ann, id, repo),
    createWorkspace: async (id, input, git) => {
      const made = await new ProjectWorkspaceService({ uow: w.uow, projects, access: env.access, clock: w.clock, tenant: "default", runGit: git }).create(ann, id, input);
      // Fixture dependency reuse is read-only test setup, not the production install policy.
      const modules = join(made.repos[0]!.path, "node_modules"); if (!existsSync(modules)) symlinkSync(resolve("node_modules"), modules, "junction");
      return made;
    },
  });
  const request = { jobId: "capture", projectId: project.id, repoName: "repo", baseCheckout: base, baseRef: "refs/heads/main", workspacesRoot: join(project.rootPath, "workspaces"), envSource: join(base, ".env"), permittedCredentialNames: ["BUILD_CREDENTIAL"], sameUserExposureAccepted: true as const, syncedExposureAccepted: false, executionMode: options.mode ?? SelfEditExecutionMode.TrustedSameUser };
  const initial = adapter.capture(request);
  const command = ["bun", "fixture.ts"];
  const add = ["git", "add", "result.txt", "process-proof.txt"], commit = ["git", "commit", "-qm", "candidate"];
  const service = new SelfEditJobsService({ uow: w.uow, access: env.access, tenant: "default", now: () => env.clock.now() });
  const job = await service.create(ann, { requestId: newId(), sessionId: w.session.id, issueId: issue.id,
    target: { repoIdentity: initial.repoIdentity, baseCheckout: base, baseRef: initial.baseRef, capturedBaseSha: initial.capturedBaseSha, deploymentId: "synthetic", deployedBuildId: "old" },
    authorization: { worktree: true, envCopy: true, localMerge: false, restart: false, executionMode: request.executionMode, commands: [command, add, commit].map((argv, index) => ({ purpose: index === 0 ? SelfEditCommandPurpose.Gate : SelfEditCommandPurpose.Candidate, argv, timeoutMs: 10000 })) }, deadline: "2099-01-01T00:00:00.000Z" });
  await w.uow.commit();
  const capture = adapter.capture({ ...request, jobId: job.jobId });
  let changed: (() => void) | undefined; let stopChecks = 0, asks = 0;
  let reservation = Promise.resolve();
  const runs = new SelfEditRuns(env, ann, { tenant: "default", preparation: adapter, processIdentity: currentSelfEditTestProcess(),
    reserveChild: async () => { const prior = reservation; let release!: () => void; reservation = new Promise<void>(done => { release = done; }); await prior; return release; },
    turns: { startTurn, executeTurn: ((childEnv, input) => {
      const real = executeTurn(childEnv, input);
      const checked = new SessionRun<Awaited<ReturnType<typeof executeTurn>>>(async function* () {
        const bound = await service.get(ann, job.jobId);
        expect(bound.phase === SelfEditPhase.Editing && bound.builder.state === SelfEditChildState.Bound || bound.phase === SelfEditPhase.Reviewing && bound.reviewer.state === SelfEditChildState.Bound || bound.phase === SelfEditPhase.Proving && bound.finalReviewer.state === SelfEditChildState.Bound).toBe(true);
        const childBinding = bound.phase === SelfEditPhase.Editing && bound.builder.state === SelfEditChildState.Bound ? bound.builder.binding : bound.phase === SelfEditPhase.Reviewing && bound.reviewer.state === SelfEditChildState.Bound ? bound.reviewer.binding : bound.phase === SelfEditPhase.Proving && bound.finalReviewer.state === SelfEditChildState.Bound ? bound.finalReviewer.binding : null;
        const childTurn = await childEnv.uow.turns.get(input.turnId);
        expect(await childEnv.uow.sessionProjects.get(childTurn!.sessionId)).toMatchObject({ projectId: project.id, workspace: childBinding!.workspaceId });
        await options.onBeforeExecute?.(bound);
        for await (const event of real) yield event;
      });
      checked.cancel = reason => real.cancel(reason);
      return checked;
    }) as typeof executeTurn },
    watch: (_job, listener) => { changed = listener; return () => { changed = undefined; }; },
    confirmConsumersStopped: async (binding, owner) => {
      stopChecks++; expect(owner.consumersStopped).toBe(true);
      expect(owner.operationReceipts.every(receipt => receipt.jobId === job.jobId && receipt.sessionId === binding.childSessionId && receipt.activeProcesses === 0)).toBe(true);
      return options.stopConfirmed !== false;
    },
  });
  const makeInput = (fence: SelfEditJob, receipt: Awaited<ReturnType<typeof runs.prepare>>, script: ScriptedGenerator, role: SelfEditRunRole = SelfEditRunRole.Builder): SelfEditChildRunInput => {
    const common = { fence, capture, parentTurnId: parentTurn.id, parentPermissions: options.parent ?? full,
    delegate: { delegate: { name: role, description: "synthetic fixture", agent: delegateAgent(role, script, { tools: builtinTools(base), settings: { permissions: {} } }) }, task: "synthetic fixture", callId: newId(), caller: ann, approver: async () => { asks++; return false; }, signal: undefined, instructions: undefined, issue: issue.number, budget: { maxSteps: 10, maxSeconds: 30 } },
    };
    return role === SelfEditRunRole.Builder ? { ...common, role, receipt, credentialNames: { [command.join(" ")]: ["BUILD_CREDENTIAL"] } }
      : { ...common, role, workspace: { workspaceId: receipt.workspaceId, rootPath: receipt.rootPath, branch: receipt.branch, receiptId: receipt.receiptId } };
  };
  return { ...w, root, base, env, adapter, service, job, capture, runs, command, add, commit, makeInput, notify: () => changed?.(), stopChecks: () => stopChecks, asks: () => asks, setStopped: (value: boolean) => { stopped = value; } };
}

const builderScript = (w: Pick<Awaited<ReturnType<typeof world>>, "command" | "add" | "commit">) => new ScriptedGenerator(
  toolCall(BuiltinTool.WriteFile, { input: { path: "result.txt", content: "job-owned write" } }),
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
  const reviewed = await w.runs.run(w.makeInput(reviewing, receipt, new ScriptedGenerator(toolCall(BuiltinTool.WriteFile, { input: { path: "result.txt", content: "reviewer must not write" } }), toolCall(BuiltinTool.ReadFile, { id: "read", input: { path: "result.txt" } }), answer("reviewed exact candidate")), SelfEditRunRole.Reviewer));
  expect(reviewed.candidateSha).toBe(built.candidateSha); expect(reviewed.childSessionId).not.toBe(built.childSessionId);
  expect((await w.service.get(ann, w.job.jobId)).phase).toBe(SelfEditPhase.Reviewing);
  expect(readFileSync(join(receipt.rootPath, "result.txt"), "utf8")).toBe("job-owned write");
  expect(w.stopChecks()).toBeGreaterThan(0);
}, 60000);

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
  const review = w.makeInput(await w.service.get(ann, w.job.jobId), receipt, new ScriptedGenerator(toolCall(BuiltinTool.ReadFile, { input: { path: "result.txt" } }), answer("final merge review fixture")), SelfEditRunRole.Reviewer);
  if (review.role !== SelfEditRunRole.Reviewer) throw new Error("fixture role mismatch");
  const result = await w.runs.run({ ...review, workspace: trialWorkspace });
  expect(result.childSessionId).not.toBe(candidateReview.childSessionId); expect(result.candidateSha).toBe(built.candidateSha);
  expect(runGit(["rev-parse", "HEAD"], w.base)).toBe(source);
  expect(existsSync(join(slot, "storage"))).toBe(false); expect(existsSync(join(trial, ".env"))).toBe(false);
  const proving = await w.service.get(ann, w.job.jobId);
  expect(proving.phase).toBe(SelfEditPhase.Proving);
  if (proving.phase === SelfEditPhase.Proving) expect(proving.finalReviewer).toMatchObject({ state: SelfEditChildState.Bound, binding: { childSessionId: result.childSessionId, workspaceId } });
}, 60000);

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
}, 60000);

test("unavailable enforced-loopback mode refuses before request validation and worktree effects", async () => {
  const w = await world({ mode: SelfEditExecutionMode.EnforcedLoopback });
  await expect(w.runs.prepare(w.job, w.capture)).rejects.toThrow("available execution boundary");
  expect((await w.service.get(ann, w.job.jobId)).phase).toBe(SelfEditPhase.Requested);
  expect(existsSync(join(w.capture.workspacesRoot, `selfedit-${w.job.jobId}`))).toBe(false);
}, 20000);

test.each([
  { name: "manual", parent: { mode: AiPermissionMode.Manual }, tool: BuiltinTool.WriteFile },
  { name: "explicit file deny", parent: { ...full, deny: [BuiltinTool.WriteFile] }, tool: BuiltinTool.WriteFile },
  { name: "explicit command deny", parent: { ...full, denyCommands: ["bun*"] }, tool: BuiltinTool.Bash },
])("canonical execution authorization does not widen parent $name", async ({ parent, tool }) => {
  const w = await world({ parent }); const receipt = await w.runs.prepare(w.job, w.capture); const job = await w.service.get(ann, w.job.jobId);
  const input = tool === BuiltinTool.Bash ? { command: w.command.join(" ") } : { path: "result.txt", content: "must not write" };
  await expect(w.runs.run(w.makeInput(job, receipt, new ScriptedGenerator(toolCall(tool, { input }), answer("done"))))).rejects.toThrow();
  expect(existsSync(join(receipt.rootPath, "result.txt"))).toBe(false); expect(existsSync(join(receipt.rootPath, "process-proof.txt"))).toBe(false);
  if (parent.mode === AiPermissionMode.Manual) expect(w.asks()).toBe(1);
}, 60000);

test("attempt/revision/generation fences refuse before creating any child", async () => {
  const w = await world(); const receipt = await w.runs.prepare(w.job, w.capture); const job = await w.service.get(ann, w.job.jobId);
  for (const field of ["attempt", "revision", "leaseGeneration"] as const) {
    const input = w.makeInput(job, receipt, new ScriptedGenerator(answer("unused")));
    await expect(w.runs.run({ ...input, fence: { ...job, [field]: job[field] + 1 } })).rejects.toThrow("Stale");
  }
  expect(await w.uow.sessions.childrenOf(w.session.id)).toHaveLength(0);
}, 60000);

test.each([true, false])("cancellation verifies only after consumer stop proof: %s", async stopped => {
  let w: Awaited<ReturnType<typeof world>>;
  w = await world({ stopConfirmed: stopped, onBeforeExecute: async bound => {
    await w.service.cancel(ann, { jobId: bound.jobId, commandId: "cancel-fixture", expectedRevision: bound.revision }); await w.uow.commit(); w.notify();
  } });
  const receipt = await w.runs.prepare(w.job, w.capture); const job = await w.service.get(ann, w.job.jobId);
  await expect(w.runs.run(w.makeInput(job, receipt, new ScriptedGenerator(toolCall(BuiltinTool.WriteFile, { input: { path: "late.txt", content: "must not write" } }), answer("done"))))).rejects.toThrow();
  expect((await w.service.get(ann, w.job.jobId)).phase).toBe(stopped ? SelfEditPhase.Cancelled : SelfEditPhase.Cancelling);
  expect(existsSync(join(receipt.rootPath, "late.txt"))).toBe(false); expect(w.stopChecks()).toBeGreaterThan(0);
}, 60000);

test("duplicate concurrent child requests reserve one durable child slot", async () => {
  const w = await world(); const receipt = await w.runs.prepare(w.job, w.capture); const job = await w.service.get(ann, w.job.jobId);
  const input = w.makeInput(job, receipt, new ScriptedGenerator(answer("no candidate")));
  const results = await Promise.allSettled([w.runs.run(input), w.runs.run({ ...input, delegate: { ...input.delegate, callId: newId() } })]);
  expect(results.every(result => result.status === "rejected")).toBe(true);
  expect(await w.uow.sessions.childrenOf(w.session.id)).toHaveLength(1);
}, 60000);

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
}, 60000);
