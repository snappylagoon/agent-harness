import { expect } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { AiPermissionMode, BuiltinTool, builtinTools } from "@agent-harness/agent";
import type { AiPermissionSettings } from "@agent-harness/agent";
import { SelfEditParentMetadata, SelfEditParentPolicyState, SelfEditChildState, SelfEditEventKind, SelfEditExecutionMode, SelfEditCommandPurpose, SelfEditPhase, newId } from "@agent-harness/core";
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
import { SelfEditParentPolicy } from "../../packages/sessions/src/selfedit/ParentPolicy";
import { SelfEditCredentials } from "@agent-harness/sessions/selfedit/Process";
import { reserveSelfEditChild } from "../../scripts/selfedit/Lock";

const roots: string[] = [];
/** A child or scanner can hold a folder for a moment on Windows (EBUSY): the removal retries for about 10 s instead of failing the test. */
export function cleanupSelfEditRunFixtures(): void { for (const root of roots.splice(0)) { if (!resolve(root).startsWith(resolve(join(tmpdir(), "selfedit-runs-")))) throw new Error("Unexpected synthetic cleanup root"); rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 500 }); } }
export const CANARY = "synthetic_self_edit_credential_8462";
export const full = { mode: AiPermissionMode.Bypass };
export const runGit = trustedWorktreeGit();

let leaseBinary: string | undefined;
/** Compiles scripts/selfedit/PromotionLease.rs once per test process. rustc is slow under load, so the timeout is long. */
export function policyLeaseBinary(): string {
  if (leaseBinary && existsSync(leaseBinary)) return leaseBinary;
  const binary = join(mkdtempSync(join(tmpdir(), "selfedit-lease-")), "policy-lease.exe");
  const compile = Bun.spawnSync(["rustc", "--edition", "2021", "scripts/selfedit/PromotionLease.rs", "-o", binary], { timeout: 180000, stdout: "pipe", stderr: "pipe", windowsHide: true });
  expect(compile.exitCode).toBe(0);
  return leaseBinary = binary;
}

export async function world(options: { foundation?: Awaited<ReturnType<typeof freshEnv>>; parentTurnPermissions?: AiPermissionSettings; parentRef?: (jobId: string) => string; leak?: boolean; longRunning?: boolean; mode?: SelfEditExecutionMode; parent?: AiPermissionSettings; stopConfirmed?: boolean; onBeforeExecute?: (job: SelfEditJob) => Promise<void> } = {}) {
  const root = mkdtempSync(join(tmpdir(), "selfedit-runs-")); roots.push(root);
  const base = join(root, "repo"); mkdirSync(base);
  runGit(["init", "-qb", "main"], base); runGit(["config", "user.name", "synthetic"], base); runGit(["config", "user.email", "synthetic@example.test"], base);
  writeFileSync(join(base, ".gitignore"), ".env\nnode_modules\n");
  writeFileSync(join(base, "fixture.ts"), `import{writeFileSync}from"node:fs";import{spawn}from"node:child_process";import{bootHarness,loadPluginsConfig}from"@agent-harness/kernel";if(process.env.HOST_SENTINEL)throw Error("inherited");if(process.env.UNPERMITTED)throw Error("unpermitted");if(!process.env.BUILD_CREDENTIAL)throw Error("missing");if(process.env.AGENT_HARNESS_PROVIDER!=="fake")throw Error("provider");const c=loadPluginsConfig(process.env.AGENT_HARNESS_PLUGINS!);if(!String(c.plugins[0]?.options?.url).includes("storage"))throw Error("storage");const kernel=await bootHarness(c);if(JSON.stringify(kernel.root.providers.ids())!==JSON.stringify(["fake"]))throw Error("provider registry");await kernel.dispose();${options.longRunning ? 'const child=spawn(process.execPath,["--no-env-file","-e","setInterval(()=>{},1000)"],{stdio:"ignore",detached:true});writeFileSync("descendant.pid",String(child.pid));child.unref();setInterval(()=>{},1000);' : ''}writeFileSync("process-proof.txt",process.cwd());${options.leak ? 'const encoded=Buffer.from(process.env.BUILD_CREDENTIAL!).toString("base64");process.stdout.write(encoded.slice(0,9));setTimeout(()=>process.stdout.write(encoded.slice(9)),20);' : 'console.log("fixture passed");'}`);
  runGit(["add", "."], base); runGit(["commit", "-qm", "fixture"], base);
  writeFileSync(join(base, ".env"), `BUILD_CREDENTIAL=${CANARY}\nUNPERMITTED=synthetic_unpermitted_757\nAGENT_HARNESS_STORAGE_URL=libsql:live-user.db\nAGENT_HARNESS_PROVIDER=live\n`);
  const w = options.foundation ?? await freshEnv(new ScriptedGenerator(answer("lead")), { settings: { permissions: options.parent ?? full } });
  const env = { ...w.env, redactor: new SecretRedactor() };
  const projects = new ProjectService({ uow: w.uow, clock: w.clock, base: join(root, "projects"), tenant: "default", access: env.access });
  const { project } = await projects.create(ann, { name: "Synthetic", repos: [base] });
  await w.uow.sessionProjects.bind(newSessionProject({ sessionId: w.session.id, projectId: project.id }));
  const { issue } = await new IssueService({ uow: w.uow, clock: w.clock, tenant: "default", access: env.access }).create(ann, { sessionId: w.session.id, title: "Synthetic self edit" });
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
    authorization: { worktree: true, envCopy: true, localMerge: false, restart: false, executionMode: request.executionMode, commands: [command, add, commit].map((argv, index) => ({ purpose: index === 0 ? SelfEditCommandPurpose.Gate : SelfEditCommandPurpose.Candidate, argv, timeoutMs: 60000 })) }, deadline: "2099-01-01T00:00:00.000Z" });
  await w.uow.commit();
  const parentTurn = (await startTurn(env, { caller: ann, sessionId: w.session.id, message: "synthetic parent", ...(options.parentTurnPermissions ? { settings: { permissions: options.parentTurnPermissions } } : {}), ...(options.parentRef ? { externalRef: options.parentRef(job.jobId), metadata: { [SelfEditParentMetadata.JobId]: job.jobId, [SelfEditParentMetadata.StartAttempt]: "1" } } : {}) })).turn;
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
  if (!options.foundation) {
    // Lower-level runner fixture: synthetic configured permissions, not original active-step authority.
    // The production binding table captures from its real held journal step instead.
    const binary = policyLeaseBinary();
    const prepare = runs.prepare.bind(runs);
    runs.prepare = async (...args) => {
      const receipt = await prepare(...args);
      const credentials = await SelfEditCredentials.open(receipt, env.redactor);
      await SelfEditParentPolicy.open({ directory: dirname(receipt.execution.storagePath), scope: { jobId: job.jobId, callerId: ann.id, callerKind: ann.kind, sessionId: w.session.id, parentTurnId: parentTurn.id, startAttempt: 1 }, permissions: options.parent ?? full, autoApprove: null,
        safe: text => credentials.safe(text), reserve: () => reserveSelfEditChild(binary, dirname(receipt.rootPath), { jobId: job.jobId, attempt: 1, deploymentId: "synthetic" }),
        readPin: async () => {
          const current = await service.get(ann, job.jobId); await w.uow.commit();
          if (current.parentPolicy.state === SelfEditParentPolicyState.Uncaptured) return null;
          const { parentTurnId, startAttempt, policyDigest } = current.parentPolicy;
          return { parentTurnId, startAttempt, policyDigest };
        },
        capture: async pin => {
          const current = await service.get(ann, job.jobId);
          await service.apply({ ...current, eventId: newId(), expectedRevision: current.revision, occurredAt: env.clock.now().toISOString(), kind: SelfEditEventKind.ParentPolicyCaptured, payload: pin }); await w.uow.commit();
        },
        verifyOriginal: async scope => {
          const original = await w.uow.turns.get(scope.parentTurnId); await w.uow.commit();
          if (!original || original.sessionId !== scope.sessionId || original.id !== parentTurn.id || scope.callerId !== ann.id || scope.callerKind !== ann.kind) throw new Error("Synthetic receipt parent differs");
        },
      });
      return receipt;
    };
  }
  const makeInput = (fence: SelfEditJob, receipt: Awaited<ReturnType<typeof runs.prepare>>, script: ScriptedGenerator, role: SelfEditRunRole = SelfEditRunRole.Builder): SelfEditChildRunInput => {
    const common = { fence, capture, parentTurnId: parentTurn.id, parentPermissions: options.parent ?? full,
    delegate: { delegate: { name: role, description: "synthetic fixture", agent: delegateAgent(role, script, { tools: builtinTools(base), settings: { permissions: {} } }) }, task: "synthetic fixture", callId: newId(), caller: ann, approver: async () => { asks++; return false; }, signal: undefined, instructions: undefined, issue: issue.number, budget: { maxSteps: 10, maxSeconds: 300 } },
    };
    return role === SelfEditRunRole.Builder ? { ...common, role, receipt, credentialNames: { [command.join(" ")]: ["BUILD_CREDENTIAL"] } }
      : { ...common, role, workspace: { workspaceId: receipt.workspaceId, rootPath: receipt.rootPath, branch: receipt.branch, receiptId: receipt.receiptId } };
  };
  return { ...w, root, base, env, parentTurn, project, issue, adapter, service, job, capture, runs, command, add, commit, makeInput, notify: () => changed?.(), stopChecks: () => stopChecks, asks: () => asks, setStopped: (value: boolean) => { stopped = value; } };
}
