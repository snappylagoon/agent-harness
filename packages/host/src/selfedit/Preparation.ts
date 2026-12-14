import { existsSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { SelfEditPhase, SelfEditChildState, SelfEditParentPolicyState } from "@agent-harness/core";
import type { AiCaller, SelfEditJob } from "@agent-harness/core";
import { ProjectService, ProjectWorkspaceService, SelfEditJobsService } from "@agent-harness/sessions/services";
import { SelfEditPreparationAdapter, SelfEditCaptureStore, SelfEditPreparationOperation, trustedWorktreeGit } from "@agent-harness/sessions/selfedit";
import type { CapturedPreparation, SelfEditPreparationRequest, SelfEditPreparationReceipt } from "@agent-harness/sessions/selfedit";
import { selfEditParentRef } from "@agent-harness/sessions/selfedit/Bindings";
import type { IHost } from "../Host";

export interface HostSelfEditPreparationOptions {
  readonly host: IHost; readonly caller: AiCaller; readonly jobId: string; readonly captureRoot: string;
  readonly exclusive: <T>(jobId: string, attempt: number, action: () => Promise<T>) => Promise<T>;
  /** Concrete controller/operation native observation and canonical terminal child provenance, supplied by Driver. */
  readonly assertStopped: (job: SelfEditJob, capture: CapturedPreparation, receipt?: SelfEditPreparationReceipt) => Promise<void>;
}

/** Production composition over the actual Host project/workspace and canonical job owners. */
export function createHostSelfEditPreparation(input: HostSelfEditPreparationOptions) {
  const options = { ...input, caller: { ...input.caller } }, host = options.host, store = new SelfEditCaptureStore(options.captureRoot);
  const git = trustedWorktreeGit();
  const read = (active = false) => host.withEnv(async env => {
    const job = await new SelfEditJobsService({ uow: env.uow, access: env.access, tenant: host.tenant }).get(options.caller, options.jobId);
    if (job.callerId !== options.caller.id || job.callerKind !== options.caller.kind || job.tenant !== host.tenant || active && Date.parse(job.deadline) <= env.clock.now().getTime()) throw new Error("Original preparation caller or job differs");
    const project = await env.uow.sessionProjects.get(job.sessionId), issue = job.issueId === null ? null : await env.uow.issues.get(job.tenant, job.issueId);
    if (!project || !issue || issue.sessionId !== job.sessionId || issue.projectId !== project.projectId) throw new Error("Original preparation project or issue differs");
    if (job.parentPolicy.state === SelfEditParentPolicyState.Captured) {
      const original = await env.uow.turns.get(job.parentPolicy.parentTurnId), caller = original?.request["caller"];
      if (!original || original.sessionId !== job.sessionId || original.tenant !== host.tenant || original.externalRef !== selfEditParentRef(job.jobId, job.parentPolicy.startAttempt) || typeof caller !== "object" || caller === null || !("id" in caller) || caller.id !== job.callerId || !("kind" in caller) || caller.kind !== job.callerKind) throw new Error("Original captured policy parent differs");
    }
    return job;
  });
  const workspace = <T>(work: (service: ProjectWorkspaceService) => Promise<T>) => host.withEnv(env => {
    const projects = new ProjectService({ uow: env.uow, access: env.access, tenant: host.tenant, base: host.projectsBase, clock: env.clock, runGit: git });
    return work(new ProjectWorkspaceService({ uow: env.uow, access: env.access, tenant: host.tenant, projects, clock: env.clock, runGit: git, hooks: null, hookRunner: null }));
  });
  const checkCapture = async (capture: CapturedPreparation) => {
    const job = await read();
    const project = await host.withEnv(env => env.uow.sessionProjects.get(job.sessionId));
    if (capture.jobId !== job.jobId || capture.projectId !== project?.projectId || capture.repoIdentity !== job.target.repoIdentity || capture.baseCheckout !== job.target.baseCheckout || capture.baseRef !== job.target.baseRef || capture.capturedBaseSha !== job.target.capturedBaseSha || capture.executionMode !== job.authorization.executionMode || !job.authorization.envCopy) throw new Error("Persisted preparation capture differs from canonical authority");
    return job;
  };
  const load = async () => { const capture = await store.load(options.jobId); await checkCapture(capture); return capture; };
  const exclusive = async <T>(jobId: string, action: () => Promise<T>) => {
    if (jobId !== options.jobId) throw new Error("Preparation reservation job differs");
    const expected = await read();
    return options.exclusive(jobId, expected.attempt, async () => {
      if (!isDeepStrictEqual(await read(), expected)) throw new Error("Preparation reservation fence changed");
      const result = await action();
      if (!isDeepStrictEqual(await read(), expected)) throw new Error("Preparation reservation fence changed");
      return result;
    });
  };
  const preparation = new SelfEditPreparationAdapter(Object.freeze({
    git,
    assertCapture: async (capture: CapturedPreparation, operation: SelfEditPreparationOperation) => {
      if (!isDeepStrictEqual(capture, await load())) throw new Error("Original persisted preparation capture differs");
      if (operation !== SelfEditPreparationOperation.Cleanup) {
        const job = await read(true);
        if (operation === SelfEditPreparationOperation.Prepare && job.phase !== SelfEditPhase.Requested && job.phase !== SelfEditPhase.Preparing && !(job.phase === SelfEditPhase.Editing && job.builder.state === SelfEditChildState.Unbound)) throw new Error("Canonical job no longer permits initial preparation");
      }
    },
    resolveWorkspace: (projectId: string, repo: string) => workspace(service => service.resolveGitWorkspace(options.caller, projectId, repo)),
    createWorkspace: (projectId: string, request: Parameters<ProjectWorkspaceService["create"]>[2], suppliedGit: typeof git) => host.withEnv(env => {
      if (typeof suppliedGit !== "function") throw new Error("Trusted workspace Git is required");
      const projects = new ProjectService({ uow: env.uow, access: env.access, tenant: host.tenant, base: host.projectsBase, clock: env.clock, runGit: suppliedGit });
      return new ProjectWorkspaceService({ uow: env.uow, access: env.access, tenant: host.tenant, projects, clock: env.clock, runGit: suppliedGit, hooks: null, hookRunner: null }).create(options.caller, projectId, request);
    }),
    exclusive,
    consumersStopped: async () => { const capture = await load(), job = await checkCapture(capture); await options.assertStopped(job, capture); return true; },
    recovery: { read: () => read(true), assertStopped: options.assertStopped },
  }));
  return Object.freeze({ preparation, load,
    capture: async (request: SelfEditPreparationRequest): Promise<CapturedPreparation> => {
      const saved = structuredClone(request), expected = await read(true);
      return options.exclusive(expected.jobId, expected.attempt, async () => {
        if (expected.phase !== SelfEditPhase.Requested || !isDeepStrictEqual(await read(), expected) || saved.jobId !== expected.jobId) throw new Error("Initial preparation capture requires the canonical requested fence");
        const project = await host.withEnv(env => env.uow.sessionProjects.get(expected.sessionId));
        if (saved.projectId !== project?.projectId || saved.baseCheckout !== expected.target.baseCheckout || saved.baseRef !== expected.target.baseRef || saved.envSource !== join(expected.target.baseCheckout, ".env") || saved.executionMode !== expected.authorization.executionMode) throw new Error("Initial capture scope differs from canonical authority");
        const target = await workspace(service => service.resolveGitWorkspace(options.caller, saved.projectId, saved.repoName));
        if (saved.repoName !== target.repoName || saved.workspacesRoot !== target.workspacesRoot) throw new Error("Initial capture project target differs");
        const path = join(options.captureRoot, options.jobId, "capture.json");
        if (existsSync(path)) {
          const captured = await load();
          const { repoIdentity: _identity, capturedBaseSha: _sha, ...scope } = captured;
          if (!isDeepStrictEqual(scope, saved)) throw new Error("Original preparation scope cannot be replaced");
          return captured;
        }
        const captured = preparation.capture(saved); await checkCapture(captured);
        await store.write(captured);
        if (!isDeepStrictEqual(await read(), expected)) throw new Error("Initial capture fence changed");
        return captured;
      });
    },
    recover: async (capture: CapturedPreparation, expected: SelfEditJob, signal?: AbortSignal) => {
      if (!isDeepStrictEqual(capture, await load()) || !isDeepStrictEqual(expected, await read())) throw new Error("Original recovery capture or fence differs");
      return preparation.recover(capture, expected, signal);
    },
  });
}
