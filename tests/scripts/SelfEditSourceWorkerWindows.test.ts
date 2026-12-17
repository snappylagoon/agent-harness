import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { randomUUID } from "node:crypto";
import { AiCallerKind, AiCallerSchema, SelfEditEventKind, SelfEditPhase } from "@agent-harness/core";
import { withTimeout } from "@agent-harness/core/Async";
import { AiPermissionMode, BuiltinTool } from "@agent-harness/agent";
import { createHost } from "@agent-harness/host";
import { SelfEditJobsService } from "@agent-harness/sessions/services";
import { observeSelfEditOperation } from "@agent-harness/sessions/selfedit/Process";
import { trustedSecretFiles } from "@agent-harness/sessions/selfedit";
import { trustedWorktreeGit } from "@agent-harness/plugin-projects";
import { NativeManagedOwner } from "../../scripts/selfedit/ManagedOwner";
import { canonicalSelfEditPath } from "../../scripts/selfedit/Lock";
import { publishSwapFile, swapDigest } from "../../scripts/selfedit/SwapFiles";
import { quietChat } from "../host/QuietChat";
import { bundledOptions } from "@agent-harness/api/Modules";

test("installed SourceWorker uses catalogue grants and real native stop for candidate restart/reproof", async () => {
  if (process.platform !== "win32") return;
  const root = mkdtempSync(join(tmpdir(), "sw-")), base = join(root, "repo"), deployment = join(root, "deployment"), helper = join(root, "owner.exe");
  await trustedSecretFiles.restrictDirectory(root);
  mkdirSync(base); mkdirSync(deployment); mkdirSync(join(deployment, "data"));
  await trustedSecretFiles.restrictDirectory(deployment);
  const git = trustedWorktreeGit(), caller = AiCallerSchema.parse({ id: "source-worker-fixture", kind: AiCallerKind.User });
  const progress = (step: string) => console.log(`[source-worker] ${step}`);
  let requests = 0, advancedBase = false;
  const model = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
    if (new URL(request.url).pathname !== "/v1/chat/completions") return new Response("synthetic route refused", { status: 404 });
    requests++;
    const body = await request.json() as { messages: { role: string; content?: string | { text?: string }[] }[]; stream?: boolean };
    const texts = body.messages.map(message => typeof message.content === "string" ? message.content : message.content?.map(part => part.text ?? "").join("\n") ?? "");
    const review = [...texts].reverse().find(text => text.includes('{"role":"reviewer"'));
    let content: string | null = null, call: { id: string; type: "function"; function: { name: string; arguments: string } } | undefined;
    const tool = (name: string, input: unknown) => ({ id: `synthetic-${requests}`, type: "function" as const, function: { name, arguments: JSON.stringify(input) } });
    const count = body.messages.filter(message => message.role === "tool").length;
    if (review) {
      if (count === 0) call = tool(BuiltinTool.FileRead, { op: "read", path: "feature.txt" });
      else { const { role: _role, report_fields: _fields, ...pins } = JSON.parse(review.slice(review.lastIndexOf('{"role":"reviewer"')));
        // A real external commit after the pinned final review must take the owning BaseAdvanced transition.
        if (typeof pins.merge_sha === "string" && !advancedBase) {
          writeFileSync(join(base, "base-advance.txt"), "synthetic external base advance\n"); git(["add", "base-advance.txt"], base); git(["commit", "-qm", "synthetic base advance"], base); advancedBase = true;
        }
        content = JSON.stringify({ ...pins, accepted: true, unresolved_findings: 0 }); }
    } else if (count === 0) call = tool(BuiltinTool.FileWrite, { op: "write", path: "feature.txt", content: "synthetic worker change\n" });
    else if (count === 1) call = tool(BuiltinTool.Bash, { command: "git add feature.txt" });
    else if (count === 2) call = tool(BuiltinTool.Bash, { command: "git commit -qm candidate" });
    else content = "candidate committed";
    const message = { role: "assistant", content, ...(call ? { tool_calls: [call] } : {}) }, finish = call ? "tool_calls" : "stop";
    if (!body.stream) return Response.json({ id: "synthetic", object: "chat.completion", created: 1, model: "m", choices: [{ index: 0, message, finish_reason: finish }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } });
    const delta = call ? { role: "assistant", tool_calls: [{ index: 0, ...call }] } : { role: "assistant", content };
    return new Response(`data: ${JSON.stringify({ id: "synthetic", object: "chat.completion.chunk", created: 1, model: "m", choices: [{ index: 0, delta, finish_reason: null }] })}\n\ndata: ${JSON.stringify({ id: "synthetic", choices: [{ index: 0, delta: {}, finish_reason: finish }] })}\n\ndata: ${JSON.stringify({ id: "synthetic", choices: [], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } })}\n\ndata: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } });
  } });
  let nativeProcess: Bun.Subprocess<"pipe", "pipe", "pipe"> | undefined, owner: NativeManagedOwner | undefined, reader: { read(): Promise<{ done: boolean; value?: Uint8Array }>; releaseLock(): void } | undefined;
  let host: Awaited<ReturnType<typeof createHost>> | undefined;
  try {
    progress("build existing native custody and exact worker script closures");
    const native = Bun.spawnSync(["rustc", "--edition", "2021", "scripts/selfedit/PromotionLease.rs", "-o", helper], { timeout: 30000, windowsHide: true }); if (native.exitCode !== 0) throw new Error(native.stderr.toString());
    for (const [source, name] of [["scripts/selfedit/SourceWorker.ts", "worker"], ["tests/scripts/fixtures/SourceWorkerController.ts", "controller"]]) {
      const built = Bun.spawnSync([process.execPath, "--no-env-file", "scripts/BuildSidecar.ts", source!, join(root, name! + ".js"), "--script", "--minify"], { timeout: 30000, windowsHide: true }); if (built.exitCode !== 0) throw new Error(built.stderr.toString());
    }
    git(["init", "-qb", "main"], base); git(["config", "user.name", "synthetic"], base); git(["config", "user.email", "synthetic@example.test"], base);
    writeFileSync(join(base, ".gitignore"), ".env\nartifact.js\nwork/\n"); git(["add", "."], base); git(["commit", "-qm", "base"], base);
    const canary = "synthetic_worker_credential_7683"; writeFileSync(join(base, ".env"), `BUILD_CREDENTIAL=${canary}\n`);
    const before = git(["rev-parse", "HEAD"], base), common = canonicalSelfEditPath(git(["rev-parse", "--path-format=absolute", "--git-common-dir"], base)), sourceOwner = join(common, "self-edit-source-owner");
    const data = join(deployment, "data"), agents = join(root, "agents"); mkdirSync(agents);
    const tools = [BuiltinTool.FileRead, BuiltinTool.FileWrite, BuiltinTool.FileWrite, BuiltinTool.Bash];
    for (const name of ["orchestrator", "builder", "reviewer"]) writeFileSync(join(agents, `${name}.agent.yaml`), JSON.stringify({ version: 1, agent: name, description: `Synthetic ${name}`, instructions: "Disposable local source-worker fixture.", tools: { enabled: name === "reviewer" ? [BuiltinTool.FileRead] : tools }, ...(name === "orchestrator" ? { delegates: ["builder", "reviewer"] } : {}) }));
    const labs = join(root, "labs.json"), providers = join(root, "providers.json"); writeFileSync(labs, '{"labs":[]}');
    writeFileSync(providers, JSON.stringify({ providers: [{ id: "synthetic", protocol: "openai", connection: { base_url: `http://127.0.0.1:${model.port}/v1`, attempts: 1, read_timeout: 30 }, models: [{ id: "m", context_length: 100000, max_completion_tokens: 2048,
      pricing: { prompt: "0.000001", completion: "0.000002" },
      overrides: { input: { modalities: ["text"], parameters: ["tools"] }, output: { modalities: ["text"], streaming: true } } }] }] }));
    const database = join(data, "engine.db"), plugins = [
      { id: "clock", module: "@agent-harness/plugin-clock/System" }, { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${database}` } },
      { id: "models", module: "@agent-harness/plugin-models/Catalogue", options: { labs, providers, watch: false } }, { id: "local", module: "@agent-harness/plugin-providers/Openai" },
      { id: "own", module: "@agent-harness/plugin-harnesses/AgentHarness" }, { id: "router", module: "@agent-harness/plugin-harnesses/Router" },
      { id: "tools", module: "@agent-harness/plugin-tools/Builtin", options: { root: base, tools } }, { id: "agents", module: "@agent-harness/plugin-agents/Directory", options: { user: agents } },
    ];
    const hostOptions = { tenant: "default", projects: join(root, "projects"), plugins, agent: { model: "synthetic:m", settings: { permissions: { mode: AiPermissionMode.Bypass } } }, catalogDelegates: true, following: true as const, secrets: { providers: ["env" as const], env: {} }, polling: { heartbeatSeconds: 0 } };
    host = await createHost({ ...hostOptions, ...bundledOptions(), plugins: plugins.map(row => row.id === "storage" ? { ...row, options: { url: `sqlite:${database}` } } : row) }); await quietChat(host);
    const { project } = await host.createProject({ caller, name: "Worker", repos: [base] }); const { session } = await host.createSession({ caller, project: project.id });
    await host.updateSessionSettings({ caller, sessionId: session.id, config: { agent: { permissions: { mode: AiPermissionMode.Bypass, allow: [] } } } });
    expect((await host.getSessionAgent({ caller, sessionId: session.id })).binding?.agentId).toBe("orchestrator");
    const { issue } = await host.createIssue({ caller, sessionId: session.id, title: "Synthetic worker change", body: "Write feature.txt and commit the isolated candidate." });
    const failGate = join(root, "fail-gate"), gate = join(root, "gate.js"); writeFileSync(failGate, "first gate fails");
    writeFileSync(gate, `import{existsSync,writeFileSync}from"node:fs";if(existsSync(${JSON.stringify(failGate)}))process.exit(7);if(process.env.AGENT_HARNESS_PROVIDER!=="fake")throw Error("provider");writeFileSync("artifact.js","export const synthetic=true;\\n");console.log("synthetic gate passed");`);
    nativeProcess = Bun.spawn([helper, sourceOwner, deployment], { env: {}, stdin: "pipe", stdout: "pipe", stderr: "pipe" }); reader = nativeProcess.stdout.getReader(); let pending = "";
    const line = () => withTimeout(10, async () => { while (!pending.includes("\n")) { const chunk = await reader!.read(); if (chunk.done) throw new Error("fixture_native_ended"); pending += new TextDecoder().decode(chunk.value); } const at = pending.indexOf("\n"), value = pending.slice(0, at).trim(); pending = pending.slice(at + 1); return value; }, () => new Error("STALE: native receipt"));
    const lease = (await line()).split(" "), receipt = { owner: { pid: Number(lease[1]), createdAt: lease[2]! }, sourceGeneration: Number(lease[3]), generation: Number(lease[4]) }, pipe = `managed-owner-${receipt.owner.pid}-${receipt.owner.createdAt}`;
    nativeProcess.stdin.write(`MANAGED ${pipe}\n`); await nativeProcess.stdin.flush(); expect(await line()).toBe("MANAGED");
    owner = new NativeManagedOwner({ binary: helper, pipeName: pipe, privateWorkingDirectory: deployment, lease: receipt, credential: async () => { throw new Error("no_engine_credentials"); } });
    const directories = await owner.registeredDirectories(AbortSignal.timeout(10000));
    const made = await host.createSelfEditJob({ caller, requestId: randomUUID(), sessionId: session.id, issueId: issue.id,
      target: { repoIdentity: common, baseCheckout: base, baseRef: "refs/heads/main", capturedBaseSha: before, deploymentId: directories.deploymentId, deployedBuildId: "old" },
      authorization: { executionMode: "trusted_same_user", worktree: true, envCopy: true, localMerge: true, restart: true, commands: [{ purpose: "candidate", argv: ["git", "add", "feature.txt"], timeoutMs: 10000 }, { purpose: "candidate", argv: ["git", "commit", "-qm", "candidate"], timeoutMs: 10000 }, { purpose: "gate", argv: [process.execPath, "--no-env-file", gate], timeoutMs: 10000 }] }, deadline: new Date(Date.now() + 480000).toISOString() });
    const jobRoot = join(deployment, "jobs", made.jobId); mkdirSync(jobRoot, { recursive: true }); await trustedSecretFiles.restrictDirectory(jobRoot);
    const policy = join(jobRoot, "policy.json"); writeFileSync(policy, JSON.stringify({ protected_paths: [], max_usd: 1, auto_approve: { enabled: true, max_files: 10, max_insertions: 100, allowed_paths: ["feature.txt"] } }));
    const program = Bun.which("git")!, sourceConfig = join(root, "source-config.json");
    writeFileSync(sourceConfig, JSON.stringify({ version: 1, hostOptions, storageUrl: `libsql:${database}`, git: { program, digest: swapDigest(program) }, source: { repoName: "repo", builder: "agent_builder", reviewer: "agent_reviewer", artifactKind: "file", artifactRelativePath: "artifact.js", permittedCredentialNames: ["BUILD_CREDENTIAL"], credentialNames: {}, sameUserExposureAccepted: true, syncedExposureAccepted: false, policy: { path: policy, digest: swapDigest(policy) } } }));
    // Three configured delegate phases plus native verification fit within the declared job deadline.
    const fixtureConfig = join(root, "controller-config.json"); writeFileSync(fixtureConfig, JSON.stringify({ root: deployment, helper, pipe, lease: receipt, worker: join(root, "worker.js"), sourceConfig, sourceTimeoutMs: 180000 }));
    const launchId = "source-worker-controller", birth = await owner.startController({ launchId, program: process.execPath, args: ["--no-env-file", join(root, "controller.js"), fixtureConfig], workingDirectory: deployment }, "fixture-prepared", AbortSignal.timeout(20000));
    await owner.bootstrapController(launchId, JSON.stringify({ controller: { launchId, ...birth } }), AbortSignal.timeout(20000));
    const step = async (index: number, attempt: number, mode: unknown) => {
      progress(`actual native source worker step ${index}`); publishSwapFile(join(deployment, `fixture-step-${index}.json`), JSON.stringify({ jobId: made.jobId, sessionId: session.id, attempt, mode, deadline: Date.parse(made.deadline) }));
      const output = join(deployment, `fixture-done-${index}.json`); let reported = Date.now();
      await withTimeout(200, async () => { while (!existsSync(output)) {
        const refusal = join(deployment, "fixture-refusal.json"); if (existsSync(refusal)) throw new Error(readFileSync(refusal, "utf8"));
        if (Date.now() - reported >= 15000) { const state = await host!.withEnv(env => new SelfEditJobsService({ uow: env.uow, tenant: "default", access: env.access }).get(caller, made.jobId)); progress(`step ${index}: ${state.phase}, requests=${requests}`); reported = Date.now(); }
        await Bun.sleep(50);
      } }, () => new Error(`STALE: worker ${index}`));
      return JSON.parse(readFileSync(output, "utf8"));
    };
    const first = await step(0, 1, { kind: "initial" });
    progress(`first worker: ${first.receipt.exitCode} ${first.diagnostic.trim()}`);
    expect(first.receipt).toMatchObject({ exitCode: 0, activeProcesses: 0, timedOut: false }); expect(first.result).toMatchObject({ phase: SelfEditPhase.Blocked, sourceMerged: false });
    expect(git(["rev-parse", "HEAD"], base)).toBe(before);
    const read = () => host!.withEnv(env => new SelfEditJobsService({ uow: env.uow, tenant: "default", access: env.access }).get(caller, made.jobId));
    const blocked = await read(); expect(blocked.phase).toBe(SelfEditPhase.Blocked);
    if (blocked.phase === SelfEditPhase.Blocked) progress(`stopped checkpoint ${blocked.checkpoint.phase}; policy=${blocked.parentPolicy.state}; code=${blocked.failureCode}; requests=${requests}; children=${await host.withEnv(async env => (await env.uow.sessions.childrenOf(session.id)).length)}`);
    if (blocked.phase === SelfEditPhase.Blocked && blocked.checkpoint.phase === SelfEditPhase.Editing && blocked.checkpoint.builder.state === "bound") {
      const child = blocked.checkpoint.builder.binding;
      const details = await host.withEnv(async env => ({ turn: await env.uow.turns.get(child.childTurnId), calls: await env.uow.toolCalls.ofTurn(child.childTurnId) }));
      const diagnostic = JSON.stringify({ code: details.turn?.errorCode, message: details.turn?.errorMessage, calls: details.calls });
      expect(diagnostic).not.toContain(canary); progress(`synthetic child failure ${diagnostic.slice(0, 6000)}`);
    }
    expect(observeSelfEditOperation(JSON.parse(readFileSync(first.intent.path, "utf8")), first.directory).state).toBe("stopped");
    await host.withEnv(async env => { const service = new SelfEditJobsService({ uow: env.uow, tenant: "default", access: env.access }); const job = await service.get(caller, made.jobId); await service.apply({ jobId: job.jobId, eventId: randomUUID(), attempt: job.attempt, expectedRevision: job.revision, leaseGeneration: job.leaseGeneration, occurredAt: new Date().toISOString(), kind: SelfEditEventKind.EffectsReconciled, payload: { receiptId: `native:${first.receipt.operationId}` } }); });
    await host.withEnv(async env => { const service = new SelfEditJobsService({ uow: env.uow, tenant: "default", access: env.access }); const job = await service.get(caller, made.jobId); await service.retry(caller, { jobId: job.jobId, commandId: randomUUID(), expectedRevision: job.revision }); });
    const candidate = await read(); expect(candidate.phase).toBe(SelfEditPhase.Verifying);
    const policyFile = join(project.rootPath, "workspaces", `selfedit-${made.jobId}`, "storage", "parent-policy.json"), originalPolicy = readFileSync(policyFile); unlinkSync(policyFile);
    const mode = { kind: "resume", priorSource: { directory: first.directory, intent: first.intent, controller: first.controller } };
    const missing = await step(1, 2, mode); expect(missing.receipt).toMatchObject({ exitCode: 1, activeProcesses: 0, timedOut: false }); expect(missing.result).toBeNull(); writeFileSync(policyFile, originalPolicy);
    const originalCompletionPath = join(first.directory, `${first.receipt.operationId}.json`), originalCompletion = readFileSync(originalCompletionPath);
    expect(() => unlinkSync(originalCompletionPath)).toThrow();
    const unknownDirectory = join(first.directory, "unknown-completion"); mkdirSync(unknownDirectory); await trustedSecretFiles.restrictDirectory(unknownDirectory);
    const unknownIntent = join(unknownDirectory, `${first.receipt.operationId}.intent.json`); writeFileSync(unknownIntent, readFileSync(first.intent.path));
    const unknownMode = { ...mode, priorSource: { ...mode.priorSource, directory: unknownDirectory, intent: { path: unknownIntent, digest: swapDigest(unknownIntent) } } };
    const unknown = await step(2, 2, unknownMode); expect(unknown.receipt).toMatchObject({ exitCode: 1, activeProcesses: 0, timedOut: false }); expect(unknown.result).toBeNull();
    // Remove only this disposable metadata control, whose actual controller is still alive and never supplied a completion.
    if (!resolve(unknownDirectory).startsWith(resolve(deployment, "jobs", made.jobId, "source", "1") + sep)) throw new Error("fixture_unknown_cleanup_escape");
    rmSync(unknownDirectory, { recursive: true }); expect(readFileSync(originalCompletionPath)).toEqual(originalCompletion);
    unlinkSync(failGate); const final = await step(3, 2, mode);
    const finalJob = await read(); expect(JSON.stringify(final)).not.toContain(canary);
    progress(`resumed worker: ${finalJob.phase}${finalJob.phase === SelfEditPhase.Blocked ? `/${finalJob.checkpoint.phase}/${finalJob.failureCode}` : ""}; requests=${requests}; ${final.diagnostic.trim()}`);
    expect(final.receipt).toMatchObject({ exitCode: 0, activeProcesses: 0, timedOut: false });
    expect(await host.withEnv(async env => (await env.uow.sessions.childrenOf(session.id)).length)).toBe(4);
    expect((await read()).parentPolicy).toEqual(candidate.parentPolicy); expect(readFileSync(join(base, ".env"), "utf8")).toBe(`BUILD_CREDENTIAL=${canary}\n`);
    expect(existsSync(join(project.rootPath, "workspaces", `selfedit-${made.jobId}`, "repo", ".env"))).toBe(false); expect(JSON.stringify([first, missing, unknown, final])).not.toContain(canary); expect(requests).toBeGreaterThan(4);
    expect(final.result).toMatchObject({ phase: SelfEditPhase.Handoff, sourceMerged: true, attempt: 3 });
    expect(advancedBase).toBe(true);
    expect(finalJob.usageProvenance?.parents.map(parent => parent.attempt)).toEqual([1, 2, 3]);
    expect(finalJob.usageProvenance?.parents[2]!.parentTurnId).toBe(finalJob.usageProvenance?.parents[1]!.parentTurnId);
    expect(finalJob.usageProvenance?.children.map(child => child.role)).toEqual(["builder", "reviewer", "final_reviewer", "final_reviewer"]);
    expect(new Set(finalJob.usageProvenance?.children.map(child => child.binding.childTurnId)).size).toBe(4);
    if (finalJob.phase !== SelfEditPhase.Handoff) throw new Error("strict_handoff_required");
    const proof = JSON.parse(readFileSync(join(jobRoot, "proofs", `${finalJob.source.proofId}.json`), "utf8"));
    expect(proof.usage).toMatchObject({ state: "priced", costUsd: "0.00003", totals: { messages: 10, unpricedMessages: 0 },
      asOfParentTurnId: finalJob.usageProvenance!.parents[1]!.parentTurnId });
    expect([...proof.usage.turnIds].sort()).toEqual([...new Set([...finalJob.usageProvenance!.parents.map(parent => parent.parentTurnId), ...finalJob.usageProvenance!.children.map(child => child.binding.childTurnId)])].sort());
    progress("read-only Source completion history across actual retry generations");
    publishSwapFile(join(deployment, "fixture-history.json"), JSON.stringify({ job: finalJob, first: first.completion, final: final.completion, refused: missing.completion }));
    let historyLabel = "";
    await withTimeout(Math.max(1, Math.min(140, (Date.parse(finalJob.deadline) - Date.now()) / 1000)), async () => {
      while (!existsSync(join(deployment, "fixture-history-done.json"))) {
        const refusal = join(deployment, "fixture-refusal.json"); if (existsSync(refusal)) throw new Error(readFileSync(refusal, "utf8"));
        const progressPath = join(deployment, "fixture-history-progress.json");
        if (existsSync(progressPath)) { const label = JSON.parse(readFileSync(progressPath, "utf8")).label; if (label !== historyLabel) { historyLabel = label; progress(`history: ${label}`); } }
        await Bun.sleep(50);
      }
    }, () => new Error("STALE: Source history read"));
    const history = JSON.parse(readFileSync(join(deployment, "fixture-history-done.json"), "utf8"));
    expect(history.first).toMatchObject({ kind: "returned", completion: { result: { phase: SelfEditPhase.Blocked, attempt: 1 } } });
    expect(history.first.historicalGeneration.deploymentGeneration).toBeLessThan(history.first.currentGeneration.deploymentGeneration);
    expect(history.final).toMatchObject({ kind: "returned", completion: { result: { phase: SelfEditPhase.Handoff, attempt: 3 },
      nativeObservation: { dispatch: { attempt: 2 }, sealed: { attempt: 3 } } } });
    expect(history.refused).toMatchObject({ kind: "stopped", completion: { outcome: "refused", receipt: { activeProcesses: 0, exitCode: 1 } } });
    expect(history).toMatchObject({ wrongDigestRefused: true, tamperedWriteRefused: true, forgedObservationRefused: true, staleCustodyRefused: true, unchangedLiveLease: true });
    expect(JSON.stringify(history)).not.toContain(canary);
    writeFileSync(join(deployment, "fixture-finish"), "done");
    await owner.currentLease(AbortSignal.timeout(5000));
    await withTimeout(10, async () => { for (;;) { const current = await owner!.observeController(launchId, AbortSignal.timeout(3000)); if (current.kind === "stopped") break; await Bun.sleep(50); } }, () => new Error("STALE: controller stop"));
    progress("real Source proof, original policy and all owned source trees stopped");
  } finally {
    await host?.dispose(); if (owner) { await owner.currentLease(AbortSignal.timeout(5000)).catch(() => undefined); await owner.shutdown(AbortSignal.timeout(15000)).catch(() => undefined); }
    if (nativeProcess && nativeProcess.exitCode === null) await withTimeout(20, () => nativeProcess!.exited, () => new Error("STALE: owned helper shutdown"));
    reader?.releaseLock(); model.stop(true); rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}, 480000);
