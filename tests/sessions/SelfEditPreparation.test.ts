import { afterEach, expect, test } from "bun:test";
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { addWorktree, runGit as executeGit, trustedWorktreeGit, prepareTrustedWorktreeGit } from "@agent-harness/plugin-projects";
import { SelfEditExecutionMode } from "@agent-harness/core";
import { SelfEditPreparationAdapter } from "@agent-harness/sessions/selfedit";
import type { SelfEditPreparationPorts, SelfEditPreparationRequest } from "@agent-harness/sessions/selfedit";
import { trustedSecretFiles } from "../../packages/sessions/src/selfedit/SecretFiles";
import { OwnerOnly } from "@agent-harness/sessions/Access";
import { ProjectService } from "@agent-harness/sessions/services/Projects";
import { ProjectWorkspaceService } from "@agent-harness/sessions/services/ProjectWorkspaces";
import { fresh } from "../db/support";

// Every trusted git call spawns git twice (a config preflight, then the command) and one preparation makes about 300 calls: 60 s alone on a Windows machine with antivirus, so more under load.
const SLOW = 180_000;
const runGit = trustedWorktreeGit(executeGit);
const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 500 }); });

function fixture(overrides: Partial<SelfEditPreparationPorts> = {}) {
  const root = mkdtempSync(join(tmpdir(), "selfedit-prepare-")); roots.push(root);
  const base = join(root, "base"), workspaces = join(root, "workspaces");
  mkdirSync(base); mkdirSync(workspaces);
  runGit(["init", "-q", "-b", "main"], base);
  runGit(["config", "user.name", "synthetic"], base); runGit(["config", "user.email", "synthetic@example.test"], base);
  writeFileSync(join(base, ".gitignore"), ".env\n");
  runGit(["add", ".gitignore"], base); runGit(["commit", "-qm", "fixture"], base);
  // Synthetic bytes, including NUL and non-UTF8. No actual user env is opened.
  const bytes = Buffer.from([65, 61, 255, 0, 10, 68, 65, 84, 65, 66, 65, 83, 69, 95, 85, 82, 76, 61, 108, 105, 118, 101]);
  writeFileSync(join(base, ".env"), bytes);
  const request: SelfEditPreparationRequest = { jobId: "fixture1", projectId: "project1", repoName: "repo", baseCheckout: base, baseRef: "refs/heads/main", workspacesRoot: workspaces, envSource: join(base, ".env"), permittedCredentialNames: ["A"], sameUserExposureAccepted: true, syncedExposureAccepted: false, executionMode: SelfEditExecutionMode.TrustedSameUser };
  const ports: SelfEditPreparationPorts = {
    exclusive: async (_job, fn) => fn(), consumersStopped: async () => true,
    resolveWorkspace: async () => ({ repoName: "repo", repoPath: base, workspacesRoot: workspaces }),
    createWorkspace: async (_project, input, git) => {
      const path = join(workspaces, input.name), dest = join(path, "repo");
      const result = addWorktree(base, dest, input.branch!, input.base, git);
      return { name: input.name, path, repos: [{ name: "repo", kind: "git", path: dest, branch: input.branch!, mode: "worktree", created: result.created, base: null, warnings: [], setup: { state: "none", command: null, hash: null } }] };
    }, ...overrides,
  };
  const adapter = new SelfEditPreparationAdapter(ports);
  return { root, base, bytes, request, ports, adapter };
}

test("no remotes: captured SHA survives base advance, exact opaque copy, retry and stopped cleanup", async () => {
  const f = fixture(); const capture = f.adapter.capture(f.request);
  runGit(["commit", "--allow-empty", "-qm", "advance"], f.base);
  const baseHead = runGit(["rev-parse", "HEAD"], f.base);
  const receipt = await f.adapter.prepare(capture);
  expect(runGit(["rev-parse", "HEAD"], receipt.rootPath)).toBe(capture.capturedBaseSha);
  expect(readFileSync(receipt.env.destinationPath)).toEqual(f.bytes);
  expect(await f.adapter.prepare(capture)).toEqual(receipt);
  expect(receipt.execution).toMatchObject({ inheritEnvironment: false, bunArgs: ["--no-env-file"], provider: "fake", dotenvLoaders: "disabled" });
  expect(receipt.execution.storagePath.startsWith(join(f.root, "workspaces"))).toBe(true);
  expect(JSON.stringify(receipt)).not.toContain("DATABASE_URL");
  await new SelfEditPreparationAdapter({ ...f.ports, consumersStopped: async () => false }).cleanup(capture, receipt).then(() => { throw new Error("expected refusal"); }, (error) => expect(error.message).toContain("confirmed stopped"));
  await f.adapter.cleanup(capture, receipt); await f.adapter.cleanup(capture, receipt);
  expect(existsSync(receipt.env.destinationPath)).toBe(false);
  expect(readFileSync(f.request.envSource)).toEqual(f.bytes);
  expect(runGit(["rev-parse", "HEAD"], f.base)).toBe(baseHead);
  expect(runGit(["status", "--porcelain"], f.base)).toBe("");
}, SLOW);

test("Windows administrative path budget refuses before reservation or Git mutation", async () => {
  if (process.platform !== "win32") return;
  let created = 0;
  const f = fixture({ createWorkspace: async () => { created++; throw new Error("must not create"); } });
  const shortCapture = f.adapter.capture(f.request);
  let workspacesRoot = join(f.root, "long-workspaces");
  while (workspacesRoot.length < 300) workspacesRoot = join(workspacesRoot, "synthetic-path-segment-0123456789");
  mkdirSync(workspacesRoot, { recursive: true });
  const capture = { ...shortCapture, workspacesRoot };
  const before = runGit(["show-ref"], f.base), worktrees = runGit(["worktree", "list", "--porcelain"], f.base);
  const refusal = "Self-edit Windows administrative path exceeds the supported 240-character budget";
  expect(() => f.adapter.capture(capture)).toThrow(refusal);
  await expect(f.adapter.prepare(capture)).rejects.toThrow(refusal);
  expect(created).toBe(0);
  expect(existsSync(join(workspacesRoot, "selfedit-fixture1"))).toBe(false);
  expect(runGit(["show-ref"], f.base)).toBe(before);
  expect(runGit(["worktree", "list", "--porcelain"], f.base)).toBe(worktrees);
  expect(runGit(["status", "--porcelain"], f.base)).toBe("");
  expect(readFileSync(f.request.envSource)).toEqual(f.bytes);
  // Independent actual Git capability probe follows the adapter's no-mutation assertions.
  // This version-specific failure is evidence, not the definition of the adapter budget.
  if (runGit(["--version"], f.base) === "git version 2.45.2.windows.1") {
    const invocation = prepareTrustedWorktreeGit(["worktree", "add", "-b", "raw-long-probe", join(workspacesRoot, "raw-repo"), shortCapture.capturedBaseSha], f.base);
    expect(() => executeGit(invocation.args, invocation.cwd, invocation.options)).toThrow("too big");
    expect(runGit(["rev-parse", "HEAD"], f.base)).toBe(shortCapture.capturedBaseSha);
    expect(runGit(["status", "--porcelain"], f.base)).toBe("");
  }
}, 20_000);

test.each(["dirty", "in_progress", "detached", "wrong_ref", "tracked_env", "unignored_env", "junction"])("capture refuses %s before effects", (kind) => {
  const f = fixture(); let request = f.request;
  switch (kind) {
    case "dirty": writeFileSync(join(f.base, "dirt"), "x"); break;
    case "in_progress": writeFileSync(join(f.base, ".git", "MERGE_HEAD"), runGit(["rev-parse", "HEAD"], f.base)); break;
    case "detached": runGit(["checkout", "--detach", "-q"], f.base); break;
    case "wrong_ref": request = { ...request, baseRef: "main" }; break;
    case "tracked_env": runGit(["add", "-f", ".env"], f.base); runGit(["commit", "-qm", "tracked synthetic env"], f.base); break;
    case "unignored_env": writeFileSync(join(f.base, ".gitignore"), ""); runGit(["add", ".gitignore"], f.base); runGit(["commit", "-qm", "no ignore"], f.base); break;
    case "junction": { const link = join(f.root, "linked"); symlinkSync(f.base, link, process.platform === "win32" ? "junction" : "dir"); request = { ...request, envSource: join(link, ".env") }; break; }
  }
  expect(() => f.adapter.capture(request)).toThrow();
  expect(existsSync(join(f.root, "workspaces", "selfedit-fixture1"))).toBe(false);
}, 20_000);

test("reconciles workspace creation and private partial copy after interrupted result", async () => {
  const f = fixture(); const capture = f.adapter.capture(f.request);
  const failing = new SelfEditPreparationAdapter({ ...f.ports, secrets: { ...trustedSecretFiles, copy(_src, dest) { writeFileSync(`${dest}.partial`, "synthetic partial"); throw new Error("injected interruption"); } } });
  await expect(failing.prepare(capture)).rejects.toThrow("injected interruption");
  const receipt = await f.adapter.prepare(capture);
  expect(readFileSync(receipt.env.destinationPath)).toEqual(f.bytes);
  expect(existsSync(`${receipt.env.destinationPath}.partial`)).toBe(false);
}, SLOW);

test.each(["branch_created", "acl_setup"])("reconciles interrupted %s before workspace receipt", async (kind) => {
  const f = fixture(); const capture = f.adapter.capture(f.request);
  const failing = new SelfEditPreparationAdapter({ ...f.ports, ...(kind === "acl_setup"
    ? { secrets: { ...trustedSecretFiles, restrictDirectory() { throw new Error("injected ACL failure"); } } }
    : { createWorkspace: async (_project, input, git) => { git(["branch", input.branch!, input.base!], f.base); throw new Error("injected branch interruption"); } }) });
  await expect(failing.prepare(capture)).rejects.toThrow(kind === "acl_setup" ? "injected ACL" : "Workspace creation failed");
  expect((await f.adapter.prepare(capture)).capturedBaseSha).toBe(capture.capturedBaseSha);
}, SLOW);

test("copy completed before receipt interruption reconciles exact bytes", async () => {
  const f = fixture(); const capture = f.adapter.capture(f.request);
  const failing = new SelfEditPreparationAdapter({ ...f.ports, secrets: { ...trustedSecretFiles, async copy(src, dest) { await trustedSecretFiles.copy(src, dest); throw new Error("lost result"); } } });
  await expect(failing.prepare(capture)).rejects.toThrow("lost result");
  const receipt = await f.adapter.prepare(capture);
  expect(readFileSync(receipt.env.destinationPath)).toEqual(f.bytes);
}, SLOW);

test("failed preparation can clean up using only its durable capture", async () => {
  const f = fixture(); const capture = f.adapter.capture(f.request);
  const failing = new SelfEditPreparationAdapter({ ...f.ports, secrets: { ...trustedSecretFiles, async copy(src, dest) { await trustedSecretFiles.copy(src, dest); throw new Error("lost result"); } } });
  await expect(failing.prepare(capture)).rejects.toThrow("lost result");
  await f.adapter.cleanup(capture);
  expect(existsSync(join(f.request.workspacesRoot, "selfedit-fixture1", "repo", ".env"))).toBe(false);
  expect(readFileSync(f.request.envSource)).toEqual(f.bytes);
}, SLOW);

test("receipt and Git failures never echo untrusted diagnostic content", async () => {
  const f = fixture(); const canary = "SYNTHETIC_DIAGNOSTIC_CANARY";
  const refusing = new SelfEditPreparationAdapter({ ...f.ports, git() { throw new Error(canary); } });
  expect(() => refusing.capture(f.request)).toThrow("Trusted preparation Git rev-parse refused configuration or failed");
  const capture = f.adapter.capture({ ...f.request, extraSecret: canary } as SelfEditPreparationRequest);
  expect(JSON.stringify(capture)).not.toContain(canary);
  await f.adapter.prepare(capture);
  writeFileSync(join(f.request.workspacesRoot, "selfedit-fixture1", "owner.json"), canary);
  await expect(f.adapter.prepare(capture)).rejects.toThrow("Invalid preparation receipt");
}, SLOW);

test("cancellation after copying removes only the owned secret", async () => {
  const controller = new AbortController();
  const f = fixture({ secrets: { ...trustedSecretFiles, async copy(src, dest) { await trustedSecretFiles.copy(src, dest); controller.abort(); } } });
  const capture = f.adapter.capture(f.request);
  await expect(f.adapter.prepare(capture, controller.signal)).rejects.toThrow("cancelled");
  expect(existsSync(join(f.root, "workspaces", "selfedit-fixture1", "repo", ".env"))).toBe(false);
  expect(readFileSync(f.request.envSource)).toEqual(f.bytes);
}, SLOW);

test("Windows native ACL is protected before writing and no broad principals inherit", async () => {
  if (process.platform !== "win32") return;
  const f = fixture(); const capture = f.adapter.capture(f.request); const receipt = await f.adapter.prepare(capture);
  const result = Bun.spawnSync(["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", "$a=Get-Acl -LiteralPath $env:FIXTURE_PATH; if (!$a.AreAccessRulesProtected) { exit 2 }; $a.GetAccessRules($true,$true,[System.Security.Principal.SecurityIdentifier]) | ForEach-Object { $_.IdentityReference.Value }",], { env: { ...process.env, FIXTURE_PATH: receipt.rootPath }, timeout: 10_000 });
  expect(result.exitCode).toBe(0);
  const principals = result.stdout.toString().trim().split(/\r?\n/);
  expect(principals).toHaveLength(2); expect(principals).toContain("S-1-5-18");
  expect(principals.some((sid) => ["S-1-1-0", "S-1-5-32-545", "S-1-5-11"].includes(sid))).toBe(false);
}, SLOW);

test("preparation binds the existing ProjectWorkspaceService without setup hooks", async () => {
  const f = fixture(); const { uow, clock } = fresh(); const access = new OwnerOnly("default");
  const caller = { id: "ann", name: null, kind: "user" as const };
  const projects = new ProjectService({ uow, clock, base: join(f.root, "projects"), tenant: "default", access });
  const { project } = await projects.create(caller, { name: "Synthetic", repos: [f.base] });
  const workspacesRoot = join(project.rootPath, "workspaces"); mkdirSync(workspacesRoot, { recursive: true });
  const service = new ProjectWorkspaceService({ uow, access, tenant: "default", projects, clock });
  const adapter = new SelfEditPreparationAdapter({ ...f.ports, resolveWorkspace: (id, repo) => service.resolveGitWorkspace(caller, id, repo), createWorkspace: (id, input, git) => new ProjectWorkspaceService({ uow, access, tenant: "default", projects, clock, runGit: git }).create(caller, id, input) });
  const capture = adapter.capture({ ...f.request, projectId: project.id, repoName: "base", workspacesRoot });
  const receipt = await adapter.prepare(capture);
  expect((await service.list(caller, project.id))[0]?.repos[0]?.path).toBe(receipt.rootPath);
}, SLOW);

test.each(["unowned_branch", "unowned_directory", "changed_candidate", "reparse_destination"])("reconciliation refuses %s", async (kind) => {
  const f = fixture(); const capture = f.adapter.capture(f.request);
  if (kind === "unowned_branch") runGit(["branch", "selfedit/fixture1"], f.base);
  else if (kind === "unowned_directory") mkdirSync(join(f.request.workspacesRoot, "selfedit-fixture1"));
  else {
    const receipt = await f.adapter.prepare(capture);
    if (kind === "changed_candidate") runGit(["commit", "--allow-empty", "-qm", "candidate changed"], receipt.rootPath);
    else {
      await f.adapter.cleanup(capture, receipt);
      symlinkSync(f.base, receipt.env.destinationPath, process.platform === "win32" ? "junction" : "dir");
    }
  }
  await expect(f.adapter.prepare(capture)).rejects.toThrow();
}, SLOW);

test.each(["repository", "workspace_root", "repo_name"])("authorized %s mismatch refuses before reservation", async (kind) => {
  const f = fixture(), other = fixture(); const capture = f.adapter.capture(f.request);
  const adapter = new SelfEditPreparationAdapter({ ...f.ports, resolveWorkspace: async () => ({ repoName: kind === "repo_name" ? "other" : "repo", repoPath: kind === "repository" ? other.base : f.base, workspacesRoot: kind === "workspace_root" ? other.request.workspacesRoot : f.request.workspacesRoot }) });
  await expect(adapter.prepare(capture)).rejects.toThrow("target differs");
  expect(existsSync(join(f.request.workspacesRoot, "selfedit-fixture1"))).toBe(false);
}, SLOW);

test("native helper refuses a source ancestor reparse without leaking bytes", async () => {
  const f = fixture(); const capture = f.adapter.capture(f.request); const receipt = await f.adapter.prepare(capture);
  await f.adapter.cleanup(capture, receipt);
  const linked = join(f.root, "source-link"); symlinkSync(f.base, linked, process.platform === "win32" ? "junction" : "dir");
  await expect(trustedSecretFiles.copy(join(linked, ".env"), receipt.env.destinationPath)).rejects.toThrow();
  expect(existsSync(receipt.env.destinationPath)).toBe(false);
}, SLOW);

test("Windows interrupted native copy leaves a private partial that retry reconciles", async () => {
  if (process.platform !== "win32") return;
  const f = fixture(); const capture = f.adapter.capture(f.request); const receipt = await f.adapter.prepare(capture);
  await f.adapter.cleanup(capture, receipt);
  const fd = openSync(f.request.envSource, "w");
  try { const chunk = Buffer.alloc(1024 * 1024, 65); for (let i = 0; i < 256; i++) writeSync(fd, chunk); } finally { closeSync(fd); }
  const child = Bun.spawn(["powershell.exe", "-NoProfile", "-NonInteractive", "-File", join(import.meta.dir, "../../packages/sessions/src/selfedit/SecretFiles.ps1"), "copy", f.request.envSource, receipt.env.destinationPath], { stdout: "pipe", stderr: "pipe", timeout: 20_000 });
  const start = Date.now(); let interrupted = false;
  try {
    while (Date.now() - start < 15_000 && child.exitCode === null) {
      if (existsSync(`${receipt.env.destinationPath}.partial`) && statSync(`${receipt.env.destinationPath}.partial`).size > 0) { child.kill(); interrupted = true; break; }
      await Bun.sleep(5);
    }
  } finally { if (child.exitCode === null) child.kill(); await child.exited; }
  expect(interrupted).toBe(true);
  expect(existsSync(receipt.env.destinationPath)).toBe(false);
  expect(existsSync(`${receipt.env.destinationPath}.partial`)).toBe(true);
  await f.adapter.prepare(capture);
  expect(statSync(receipt.env.destinationPath).size).toBe(256 * 1024 * 1024);
  expect(statSync(f.request.envSource).size).toBe(256 * 1024 * 1024);
  expect(existsSync(`${receipt.env.destinationPath}.partial`)).toBe(false);
}, SLOW);

test("preparation Git runs with an explicit environment and disabled checkout hooks", async () => {
  const f = fixture(); const observed: string[][] = [];
  mkdirSync(join(f.base, ".git", "hooks"), { recursive: true });
  writeFileSync(join(f.base, ".git", "hooks", "post-checkout"), "#!/bin/sh\necho ran > unexpected-hook\n", { mode: 0o755 });
  const adapter = new SelfEditPreparationAdapter({ ...f.ports, git: (args, cwd, options) => {
    observed.push(Object.keys(options?.environment ?? {}).sort());
    expect(args.slice(0, 2)).toEqual(["-c", `core.hooksPath=${process.platform === "win32" ? "NUL" : "/dev/null"}`]);
    return executeGit(args, cwd, options);
  } });
  const receipt = await adapter.prepare(adapter.capture(f.request));
  expect(observed.length).toBeGreaterThan(0);
  expect(observed.every((names) => names.every((name) => ["PATH", "SystemRoot", "TEMP", "TMP", "GIT_CONFIG_NOSYSTEM", "GIT_CONFIG_SYSTEM", "GIT_CONFIG_GLOBAL", "GIT_ATTR_NOSYSTEM"].includes(name)))).toBe(true);
  expect(existsSync(join(receipt.rootPath, "unexpected-hook"))).toBe(false);
}, SLOW);

test("Windows cancellation during native copying confirms helper exit before secret cleanup", async () => {
  if (process.platform !== "win32") return;
  const f = fixture(); const capture = f.adapter.capture(f.request); const receipt = await f.adapter.prepare(capture);
  await f.adapter.cleanup(capture, receipt);
  const fd = openSync(f.request.envSource, "w");
  try { const chunk = Buffer.alloc(1024 * 1024, 66); for (let i = 0; i < 256; i++) writeSync(fd, chunk); } finally { closeSync(fd); }
  const controller = new AbortController(); const pending = f.adapter.prepare(capture, controller.signal);
  // Observe rejection immediately so abort cannot create an unhandled rejection.
  const result = pending.then(() => "unexpected success", (error: Error) => error.message);
  const start = Date.now(); let cancelled = false;
  while (Date.now() - start < 15_000) {
    if (existsSync(`${receipt.env.destinationPath}.partial`) && statSync(`${receipt.env.destinationPath}.partial`).size > 0) { controller.abort(); cancelled = true; break; }
    await Bun.sleep(5);
  }
  if (!cancelled) controller.abort();
  expect(await result).toContain("cancelled"); expect(cancelled).toBe(true);
  expect(existsSync(receipt.env.destinationPath)).toBe(false);
  expect(existsSync(`${receipt.env.destinationPath}.partial`)).toBe(false);
  expect(statSync(f.request.envSource).size).toBe(256 * 1024 * 1024);
}, SLOW);

test("the public preparation bundle embeds its trusted native helper", async () => {
  const f = fixture(); const outdir = join(f.root, "bundle");
  const result = await Bun.build({ entrypoints: [join(import.meta.dir, "../../packages/sessions/src/selfedit/Prepare.ts")], target: "bun", outdir });
  expect(result.success).toBe(true);
  const { SelfEditPreparationAdapter: BundledAdapter } = await import(result.outputs[0]!.path);
  const adapter = new BundledAdapter(f.ports) as SelfEditPreparationAdapter;
  const receipt = await adapter.prepare(adapter.capture(f.request));
  expect(readFileSync(receipt.env.destinationPath)).toEqual(f.bytes);
  expect(existsSync(join(outdir, "SecretFiles.ps1"))).toBe(false);
}, SLOW);
