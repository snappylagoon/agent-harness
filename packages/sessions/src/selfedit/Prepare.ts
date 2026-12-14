import { closeSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";

import { listWorktrees, normalizePath, trustedWorktreeGit } from "@agent-harness/plugin-projects";
import type { GitRunner } from "@agent-harness/plugin-projects";
export { trustedWorktreeGit } from "@agent-harness/plugin-projects";
import { SelfEditExecutionMode, SelfEditPhase, SelfEditParentPolicyState } from "@agent-harness/core";
import type { SelfEditJob } from "@agent-harness/core";

import type { CreateWorkspaceInput, WorkspaceCreated } from "../services/ProjectWorkspaces";
import { noLinks, trustedSecretFiles } from "./SecretFiles";
import type { SecretFilePort } from "./SecretFiles";
import { SelfEditCredentials } from "./Credentials";
import { SelfEditParentPolicy } from "./ParentPolicy";
import type { ISecretRedactor } from "../secrets/SecretStore";
export { SelfEditCaptureStore } from "./Capture";
export { noLinks, trustedSecretFiles } from "./SecretFiles";

/** Effect inputs, not a second job state machine. Persist capture before calling prepare. */
export interface SelfEditPreparationRequest {
  readonly jobId: string;
  readonly projectId: string;
  readonly repoName: string;
  readonly baseCheckout: string;
  readonly baseRef: string;
  readonly workspacesRoot: string;
  readonly envSource: string;
  readonly permittedCredentialNames: readonly string[];
  /** Explicit same-user code trust and Syncthing exposure decision, captured by the authorization owner. */
  readonly sameUserExposureAccepted: true;
  readonly syncedExposureAccepted: boolean;
  readonly executionMode: SelfEditExecutionMode;
}

export interface CapturedPreparation extends SelfEditPreparationRequest {
  readonly repoIdentity: string;
  readonly capturedBaseSha: string;
}

export interface SelfEditPreparationReceipt {
  readonly receiptId: string;
  readonly jobId: string;
  readonly repoIdentity: string;
  readonly baseCheckout: string;
  readonly baseRef: string;
  readonly capturedBaseSha: string;
  readonly workspaceId: string;
  readonly rootPath: string;
  readonly branch: string;
  readonly env: { readonly sourcePath: string; readonly destinationPath: string; readonly credentialNames: readonly string[] };
  /** Consumer must enforce this launch contract; preparation never runs candidate code. */
  readonly execution: {
    readonly inheritEnvironment: false;
    readonly allowedHostEnvironmentNames: readonly string[];
    readonly bunArgs: readonly ["--no-env-file"];
    readonly dotenvLoaders: "disabled";
    readonly provider: "fake";
    readonly storagePath: string;
    readonly network: SelfEditExecutionMode;
  };
}

export interface SelfEditPreparationPorts {
  /** Bind caller once to ProjectWorkspaceService.resolveGitWorkspace; verify before any effects. */
  readonly resolveWorkspace: (projectId: string, repoName: string) => Promise<{ readonly repoName: string; readonly repoPath: string; readonly workspacesRoot: string }>;
  /** Bind caller once to ProjectWorkspaceService.create. No setup hooks are supplied. */
  readonly createWorkspace: (projectId: string, input: CreateWorkspaceInput, git: GitRunner) => Promise<WorkspaceCreated>;
  /** Canonical job owner supplies serialization and durable ownership fencing. */
  readonly exclusive: <T>(jobId: string, action: () => Promise<T>) => Promise<T>;
  readonly consumersStopped: (jobId: string) => Promise<boolean>;
  readonly git?: GitRunner;
  readonly secrets?: SecretFilePort;
  /** Production composition binds every effect to its immutable persisted capture. */
  readonly assertCapture?: (capture: CapturedPreparation, operation: SelfEditPreparationOperation) => Promise<void>;
  readonly recovery?: {
    readonly read: (jobId: string) => Promise<SelfEditJob>;
    readonly assertStopped: (job: SelfEditJob, capture: CapturedPreparation, receipt: SelfEditPreparationReceipt) => Promise<void>;
  };
}
export const SelfEditPreparationOperation = { Prepare: "prepare", Recover: "recover", Cleanup: "cleanup" } as const;
export type SelfEditPreparationOperation = (typeof SelfEditPreparationOperation)[keyof typeof SelfEditPreparationOperation];

/** Process-local owner capability; the serialized receipt alone cannot reopen credentials. */
export interface SelfEditPreparationRecovery { readonly receipt: SelfEditPreparationReceipt }
const recoveryOwners = new WeakMap<SelfEditPreparationRecovery, (redactor: ISecretRedactor, validate: () => Promise<void>) => Promise<SelfEditCredentials>>();

function retainedCandidate(job: SelfEditJob) {
  switch (job.phase) {
    case SelfEditPhase.Verifying: case SelfEditPhase.Reviewing: case SelfEditPhase.Integrating: return job.candidate;
    case SelfEditPhase.Proving: return job.integration;
    case SelfEditPhase.AwaitingPromotion: return job.proof;
    default: throw new Error("Preparation recovery requires a retained canonical candidate");
  }
}

type Reservation = { readonly capture: CapturedPreparation; readonly receipt: SelfEditPreparationReceipt };

function safeName(name: string): void {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,100}$/.test(name)) throw new Error("Invalid preparation identifier");
}

function samePath(a: string, b: string): boolean { return normalizePath(a) === normalizePath(b); }

/** Conservative supported adapter budget, not a universal Git/NTFS capability limit.
 * Git for Windows 2.45.2 can reject administrative paths even with longpaths=true.
 * Leave room below legacy MAX_PATH for Git-generated lock/collision suffixes.
 */
function supportedAdministrativePaths(capture: SelfEditPreparationRequest, repoIdentity: string): void {
  if (process.platform !== "win32") return;
  const root = join(capture.workspacesRoot, `selfedit-${capture.jobId}`, capture.repoName);
  const administrativePaths = [
    join(root, ".git"),
    join(repoIdentity, "worktrees", capture.repoName, "gitdir"),
    join(repoIdentity, "refs", "heads", "selfedit", `${capture.jobId}.lock`),
  ];
  if (administrativePaths.some((path) => path.length >= 240)) throw new Error("Self-edit Windows administrative path exceeds the supported 240-character budget");
}

function entryExists(path: string): boolean {
  try { lstatSync(path); return true; }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return false; throw error; }
}

function syncedAncestor(path: string): boolean {
  for (let current = resolve(path);;) {
    if (existsSync(join(current, ".stfolder"))) return true;
    const parent = resolve(current, "..");
    if (parent === current) return false;
    current = parent;
  }
}

function atomicJson(path: string, value: unknown): void {
  const tmp = `${path}.next`;
  if (existsSync(tmp)) { noLinks(tmp); unlinkSync(tmp); }
  const fd = openSync(tmp, "wx", 0o600);
  try { writeFileSync(fd, JSON.stringify(value)); fsyncSync(fd); } finally { closeSync(fd); }
  renameSync(tmp, path);
}

function readReceipt(path: string): unknown {
  noLinks(path);
  try { return JSON.parse(readFileSync(path, "utf8")); }
  catch { throw new Error("Invalid preparation receipt"); }
}

/**
 * Trusted local effect adapter; canonical job transitions remain with SelfEditJobs.
 * Observed effect                 Action / invariant
 * absent reservation             reserve private directory, persist ownership before Git
 * owned reservation, no checkout create via workspace service at captured SHA
 * owned checkout, no env          persist copy intent, exclusive opaque copy
 * copy intent + private partial  confirmed stopped -> remove partial, retry
 * copy intent + complete env     verify exact bytes/permissions, record ready
 * cancel / cleanup               confirmed helper + consumer exit -> unlink owned secrets
 * unknown owner/identity         refuse; never reset, stash or delete an unknown path
 */
export class SelfEditPreparationAdapter {
  private readonly git: GitRunner;
  private readonly secrets: SecretFilePort;
  constructor(private readonly ports: SelfEditPreparationPorts) {
    this.git = trustedWorktreeGit(ports.git);
    this.secrets = ports.secrets ?? trustedSecretFiles;
  }

  capture(request: SelfEditPreparationRequest): CapturedPreparation {
    safeName(request.jobId); safeName(request.repoName);
    if (!Object.values(SelfEditExecutionMode).includes(request.executionMode)) throw new Error("Explicit execution mode is required");
    if (request.sameUserExposureAccepted !== true || request.permittedCredentialNames.length === 0 || request.permittedCredentialNames.some((name) => !/^[A-Z_][A-Z0-9_]*$/.test(name))) throw new Error("Unresolved environment authorization");
    if (!request.baseRef.startsWith("refs/heads/")) throw new Error("An explicit local branch is required");
    for (const path of [request.baseCheckout, request.workspacesRoot, request.envSource]) noLinks(path);
    if (!samePath(request.envSource, join(request.baseCheckout, ".env")) || !lstatSync(request.envSource).isFile()) throw new Error("Explicit regular base .env required");
    if (request.syncedExposureAccepted !== true && (syncedAncestor(request.baseCheckout) || syncedAncestor(request.workspacesRoot))) throw new Error("Synced exposure is unresolved");
    const baseCheckout = realpathSync(request.baseCheckout);
    if (!samePath(this.git(["rev-parse", "--show-toplevel"], baseCheckout), baseCheckout)) throw new Error("Ambiguous base checkout");
    this.cleanBase(baseCheckout, request.baseRef);
    this.ignored(baseCheckout);
    const repoIdentity = realpathSync(this.git(["rev-parse", "--path-format=absolute", "--git-common-dir"], baseCheckout));
    supportedAdministrativePaths(request, repoIdentity);
    const matches = listWorktrees(baseCheckout, this.git).filter((entry) => entry.branch === request.baseRef.slice("refs/heads/".length));
    if (matches.length !== 1 || !samePath(matches[0]!.path, baseCheckout)) throw new Error("Ambiguous branch checkout");
    const capturedBaseSha = this.git(["rev-parse", "--verify", "HEAD^{commit}"], baseCheckout);
    if (this.git(["rev-parse", "--verify", `${request.baseRef}^{commit}`], baseCheckout) !== capturedBaseSha) throw new Error("Base changed during capture");
    this.cleanBase(baseCheckout, request.baseRef);
    return { jobId: request.jobId, projectId: request.projectId, repoName: request.repoName, baseRef: request.baseRef, baseCheckout, envSource: realpathSync(request.envSource), workspacesRoot: realpathSync(request.workspacesRoot), permittedCredentialNames: [...request.permittedCredentialNames], sameUserExposureAccepted: true, syncedExposureAccepted: request.syncedExposureAccepted === true, executionMode: request.executionMode, repoIdentity, capturedBaseSha };
  }

  async prepare(capture: CapturedPreparation, signal?: AbortSignal): Promise<SelfEditPreparationReceipt> {
    return this.ports.exclusive(capture.jobId, async () => {
      const check = () => { if (signal?.aborted) throw new Error("Preparation cancelled"); };
      check();
      supportedAdministrativePaths(capture, capture.repoIdentity);
      await this.ports.assertCapture?.(capture, SelfEditPreparationOperation.Prepare);
      const current = this.capture(capture);
      if (!samePath(current.repoIdentity, capture.repoIdentity)) throw new Error("Repository identity changed");
      if (!isDeepStrictEqual({ ...current, capturedBaseSha: capture.capturedBaseSha }, capture)) throw new Error("Preparation capture contains unrecognized or changed fields");
      const target = await this.ports.resolveWorkspace(capture.projectId, capture.repoName);
      noLinks(target.repoPath); noLinks(target.workspacesRoot);
      const targetIdentity = realpathSync(this.git(["rev-parse", "--path-format=absolute", "--git-common-dir"], target.repoPath));
      if (target.repoName !== capture.repoName || !samePath(target.workspacesRoot, capture.workspacesRoot) || !samePath(targetIdentity, capture.repoIdentity)) throw new Error("Authorized project workspace target differs from captured repository");
      // Base may advance; workspace still starts at the persisted captured SHA.
      if (!/^[0-9a-f]{40,64}$/.test(capture.capturedBaseSha)) throw new Error("Invalid captured commit");
      if (this.git(["rev-parse", "--verify", `${capture.capturedBaseSha}^{commit}`], capture.baseCheckout) !== capture.capturedBaseSha) throw new Error("Captured commit unavailable");
      const workspaceId = `selfedit-${capture.jobId}`;
      const reservationPath = join(capture.workspacesRoot, workspaceId);
      const rootPath = join(reservationPath, capture.repoName);
      const receipt = this.receipt(capture);
      if (!(await this.ports.consumersStopped(capture.jobId))) throw new Error("Preparation consumers are not confirmed stopped");
      const marker = join(reservationPath, "owner.json");
      if (!existsSync(reservationPath)) {
        // Branch collisions are refused before reserving any path.
        if (this.branchExists(capture.baseCheckout, receipt.branch)) throw new Error("Unowned branch exists");
        mkdirSync(reservationPath, { mode: 0o700 });
        atomicJson(marker, { capture, receipt } satisfies Reservation);
      } else {
        this.assertOwned(reservationPath, capture, receipt);
      }
      // Ownership contains paths/names only. Retry can repair a failed ACL setup before any secret exists.
      await this.secrets.restrictDirectory(reservationPath);
      check();
      const existing = listWorktrees(capture.baseCheckout, this.git).find((entry) => samePath(entry.path, rootPath));
      if (existing === undefined && this.branchExists(capture.baseCheckout, receipt.branch)) {
        if (this.git(["rev-parse", `refs/heads/${receipt.branch}`], capture.baseCheckout) !== capture.capturedBaseSha) throw new Error("Partial branch changed");
      }
      let result: WorkspaceCreated;
      try { result = await this.ports.createWorkspace(capture.projectId, { name: workspaceId, repos: [capture.repoName], branch: receipt.branch, base: capture.capturedBaseSha, includeFolders: false }, this.git); }
      catch { throw new Error("Workspace creation failed; reconcile owned reservation"); }
      if (!samePath(result.path, reservationPath) || result.repos.length !== 1 || !samePath(result.repos[0]!.path, rootPath)) throw new Error("Workspace service returned a different target");
      noLinks(rootPath);
      if (!samePath(realpathSync(this.git(["rev-parse", "--path-format=absolute", "--git-common-dir"], rootPath)), capture.repoIdentity) || this.git(["symbolic-ref", "HEAD"], rootPath) !== `refs/heads/${receipt.branch}` || this.git(["rev-parse", "HEAD"], rootPath) !== capture.capturedBaseSha) throw new Error("Workspace identity changed");
      const env = receipt.env.destinationPath;
      const intent = join(reservationPath, "env-intent.json");
      if (existsSync(intent)) {
        if (!isDeepStrictEqual(readReceipt(intent), receipt)) throw new Error("Environment receipt changed");
      }
      // Remove only a known private partial before checking worktree cleanliness.
      if (entryExists(`${env}.partial`)) {
        if (!existsSync(intent) || this.git(["ls-files", "--", ".env.partial"], rootPath) !== "") throw new Error("Unowned partial secret");
        noLinks(`${env}.partial`); unlinkSync(`${env}.partial`);
      }
      this.cleanBase(rootPath, `refs/heads/${receipt.branch}`);
      this.ignored(rootPath);
      await this.secrets.restrictDirectory(rootPath);
      mkdirSync(join(reservationPath, "storage"), { recursive: true, mode: 0o700 });
      await this.secrets.restrictDirectory(join(reservationPath, "storage"));
      check();
      if (entryExists(env)) {
        if (!existsSync(intent)) throw new Error("Secret exists without trusted receipt; reconcile required");
        await this.secrets.verify(capture.envSource, env);
      } else {
        atomicJson(intent, receipt);
        try { await this.secrets.copy(capture.envSource, env, signal); }
        catch (error) {
          // Trusted helper has confirmed exit. Cancellation cleanup still requires the canonical consumer fence.
          if (signal?.aborted && await this.ports.consumersStopped(capture.jobId)) {
            for (const owned of [env, `${env}.partial`]) if (entryExists(owned)) { noLinks(owned); unlinkSync(owned); }
          }
          throw error;
        }
      }
      if (signal?.aborted) {
        if (!(await this.ports.consumersStopped(capture.jobId))) throw new Error("Cancelled preparation requires consumer cleanup");
        noLinks(env); unlinkSync(env); check();
      }
      await this.ports.assertCapture?.(capture, SelfEditPreparationOperation.Prepare);
      atomicJson(join(reservationPath, "env-ready.json"), receipt);
      check();
      return receipt;
    });
  }

  async recover(captured: CapturedPreparation, expected: SelfEditJob, signal?: AbortSignal): Promise<SelfEditPreparationRecovery> {
    const capture = structuredClone(captured), job = structuredClone(expected), receipt = this.receipt(capture);
    const check = async () => {
      if (signal?.aborted || !this.ports.recovery) throw new Error("Preparation recovery is unavailable or cancelled");
      await this.ports.assertCapture?.(capture, SelfEditPreparationOperation.Recover);
      if (!capture.syncedExposureAccepted && (syncedAncestor(capture.baseCheckout) || syncedAncestor(capture.workspacesRoot))) throw new Error("Recovery synced exposure is unresolved");
      const current = await this.ports.recovery.read(job.jobId);
      if (!isDeepStrictEqual(current, job) || current.parentPolicy.state !== SelfEditParentPolicyState.Captured || !current.authorization.envCopy || current.authorization.executionMode !== capture.executionMode || capture.executionMode !== SelfEditExecutionMode.TrustedSameUser || current.jobId !== capture.jobId || current.target.repoIdentity !== capture.repoIdentity || current.target.baseCheckout !== capture.baseCheckout || current.target.baseRef !== capture.baseRef || current.target.capturedBaseSha !== capture.capturedBaseSha) throw new Error("Stale or mismatched preparation recovery");
      const candidate = retainedCandidate(current);
      if (!isDeepStrictEqual(candidate.workspace, { workspaceId: receipt.workspaceId, rootPath: receipt.rootPath, branch: receipt.branch, receiptId: receipt.receiptId })) throw new Error("Retained recovery workspace differs");
      this.assertOwned(join(capture.workspacesRoot, receipt.workspaceId), capture, receipt);
      if (!isDeepStrictEqual(readReceipt(join(capture.workspacesRoot, receipt.workspaceId, "env-ready.json")), receipt) || !isDeepStrictEqual(readReceipt(join(capture.workspacesRoot, receipt.workspaceId, "env-intent.json")), receipt)) throw new Error("Preparation recovery receipt differs");
      const target = await this.ports.resolveWorkspace(capture.projectId, capture.repoName);
      if (target.repoName !== capture.repoName || !samePath(target.workspacesRoot, capture.workspacesRoot)) throw new Error("Recovery project scope changed");
      for (const root of [target.repoPath, receipt.rootPath, capture.baseCheckout]) {
        noLinks(root);
        if (!samePath(realpathSync(this.git(["rev-parse", "--path-format=absolute", "--git-common-dir"], root)), capture.repoIdentity)) throw new Error("Recovery repository identity changed");
      }
      const worktrees = listWorktrees(capture.baseCheckout, this.git), matches = worktrees.filter(entry => samePath(entry.path, receipt.rootPath));
      if (matches.length !== 1 || matches[0]!.branch !== receipt.branch || worktrees.filter(entry => entry.branch === receipt.branch).length !== 1 || this.git(["rev-parse", "HEAD"], receipt.rootPath) !== candidate.candidateSha) throw new Error("Recovery candidate identity changed");
      if (this.git(["symbolic-ref", "HEAD"], capture.baseCheckout) !== capture.baseRef) throw new Error("Recovery base ref changed");
      this.cleanBase(receipt.rootPath, `refs/heads/${receipt.branch}`); this.ignored(receipt.rootPath);
      await SelfEditParentPolicy.verifyCaptured(join(capture.workspacesRoot, receipt.workspaceId, "storage"), current, current.parentPolicy);
      await this.ports.recovery.assertStopped(current, capture, receipt);
      if (!isDeepStrictEqual(await this.ports.recovery.read(job.jobId), job) || signal?.aborted) throw new Error("Preparation recovery fence changed");
    };
    try { await this.ports.exclusive(job.jobId, check); }
    catch { throw new Error("Trusted preparation recovery refused"); }
    const handle = Object.freeze({ receipt: structuredClone(receipt) });
    recoveryOwners.set(handle, async (redactor, validate) => this.ports.exclusive(job.jobId, async () => {
      await validate(); await check();
      const env = receipt.env.destinationPath;
      if (entryExists(env) || entryExists(`${env}.partial`)) throw new Error("Recovery secret requires stopped-owner cleanup");
      try {
        await this.secrets.restrictDirectory(receipt.rootPath);
        await validate(); await check();
        await this.secrets.copy(capture.envSource, env, signal);
        await this.secrets.verify(capture.envSource, env);
        await validate(); await check();
        const credentials = await SelfEditCredentials.open(receipt, redactor);
        await validate(); await check();
        return credentials;
      } finally {
        // The helper has exited; never delete without the same canonical/native stopped proof.
        if (this.ports.recovery) await this.ports.recovery.assertStopped(job, capture, receipt);
        for (const owned of [env, `${env}.partial`]) if (entryExists(owned)) { noLinks(owned); if (!lstatSync(owned).isFile()) throw new Error("Unsafe recovery cleanup target"); unlinkSync(owned); }
        await validate(); await check();
      }
    }));
    return handle;
  }

  static async openRecovery(handle: SelfEditPreparationRecovery, redactor: ISecretRedactor, validate: () => Promise<void>): Promise<SelfEditCredentials> {
    const reopen = recoveryOwners.get(handle);
    if (!reopen) throw new Error("Unknown preparation recovery owner");
    recoveryOwners.delete(handle);
    try { return await reopen(redactor, validate); }
    catch { throw new Error("Trusted credential recovery refused"); }
  }

  async cleanup(capture: CapturedPreparation, receipt?: SelfEditPreparationReceipt): Promise<void> {
    await this.ports.exclusive(capture.jobId, async () => {
      safeName(capture.jobId); safeName(capture.repoName);
      await this.ports.assertCapture?.(capture, SelfEditPreparationOperation.Cleanup);
      if (!(await this.ports.consumersStopped(capture.jobId))) throw new Error("Cleanup consumers are not confirmed stopped");
      const reservationPath = join(capture.workspacesRoot, `selfedit-${capture.jobId}`);
      if (!entryExists(reservationPath)) return;
      // Lost-result / cancellation callers have only the durable capture; recover the sanitized receipt internally.
      const selected = receipt ?? (readReceipt(join(reservationPath, "owner.json")) as Reservation | null)?.receipt;
      if (selected === undefined || selected.workspaceId !== `selfedit-${capture.jobId}` || !samePath(selected.rootPath, join(capture.workspacesRoot, selected.workspaceId, capture.repoName)) || !samePath(selected.env.destinationPath, join(selected.rootPath, ".env"))) throw new Error("Cleanup identity mismatch");
      this.assertOwned(reservationPath, capture, selected);
      for (const path of [selected.env.destinationPath, `${selected.env.destinationPath}.partial`]) {
        const rel = relative(reservationPath, path);
        if (rel.startsWith("..") || isAbsolute(rel) || samePath(path, capture.envSource)) throw new Error("Cleanup path is not job owned");
        if (entryExists(path)) { noLinks(path); if (!lstatSync(path).isFile()) throw new Error("Cleanup target is not regular"); unlinkSync(path); }
      }
      // Retain worktree, branch and non-secret evidence; never force remove user edits.
    });
  }

  private receipt(capture: CapturedPreparation): SelfEditPreparationReceipt {
    const workspaceId = `selfedit-${capture.jobId}`, reservationPath = join(capture.workspacesRoot, workspaceId), rootPath = join(reservationPath, capture.repoName);
    return {
        receiptId: workspaceId, jobId: capture.jobId, repoIdentity: capture.repoIdentity, baseCheckout: capture.baseCheckout, baseRef: capture.baseRef, capturedBaseSha: capture.capturedBaseSha,
        workspaceId, rootPath, branch: `selfedit/${capture.jobId}`,
        env: { sourcePath: capture.envSource, destinationPath: join(rootPath, ".env"), credentialNames: [...capture.permittedCredentialNames] },
        execution: { inheritEnvironment: false, allowedHostEnvironmentNames: ["PATH", "SystemRoot", "TEMP", "TMP"], bunArgs: ["--no-env-file"], dotenvLoaders: "disabled", provider: "fake", storagePath: join(reservationPath, "storage", "candidate.db"), network: capture.executionMode },
      };
  }

  private assertOwned(path: string, capture: CapturedPreparation, receipt: SelfEditPreparationReceipt): void {
    noLinks(path);
    const owner = readReceipt(join(path, "owner.json")) as Reservation | null;
    if (owner === null || !isDeepStrictEqual(owner.capture, capture) || !isDeepStrictEqual(owner.receipt, receipt)) throw new Error("Reservation belongs to another request");
  }

  private ignored(path: string): void {
    if (this.git(["ls-files", "--", ".env"], path) !== "") throw new Error("Environment file is tracked");
    this.git(["check-ignore", "--quiet", "--", ".env"], path);
  }

  private cleanBase(path: string, ref: string): void {
    if (this.git(["symbolic-ref", "HEAD"], path) !== ref) throw new Error("Base ref changed or detached");
    if (this.git(["status", "--porcelain", "--untracked-files=all"], path) !== "") throw new Error("Dirty preparation target");
    for (const name of ["MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "rebase-merge", "rebase-apply", "sequencer", "BISECT_LOG", "index.lock"]) {
      if (existsSync(this.git(["rev-parse", "--path-format=absolute", "--git-path", name], path))) throw new Error("Git operation in progress");
    }
  }

  private branchExists(path: string, branch: string): boolean {
    return this.git(["for-each-ref", "--format=%(refname)", `refs/heads/${branch}`], path).split("\n").includes(`refs/heads/${branch}`);
  }
}
