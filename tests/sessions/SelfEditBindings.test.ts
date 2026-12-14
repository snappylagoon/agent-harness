import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { trustedSecretFiles } from "../../packages/sessions/src/selfedit/SecretFiles";
import type { SelfEditBindingsInput } from "@agent-harness/sessions/selfedit/Bindings";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { AiPermissionMode, AiTurnOutcome, AiToolAccess, BuiltinTool, builtinTools, aiToolCompleted, aiToolFailedWith, AiToolErrorKind } from "@agent-harness/agent";
import type { AiApprover } from "@agent-harness/agent/tools/Approval";
import { AiToolCallState } from "@agent-harness/agent/tools/Call";
import { Approval, appendMessages, authorizePendingTool, startAuthorizedTool, finishAuthorizedTool, finishHarness } from "@agent-harness/agent/ToolAuthorization";
import type { AiAgentContext, AiPendingToolAuthorization } from "@agent-harness/agent/ToolAuthorization";
import { aiHarnessCapabilities } from "@agent-harness/agent/harness/Port";
import { aiHarnessEnd } from "@agent-harness/agent/harness/Signals";
import { isBuiltAgent } from "@agent-harness/sessions/Agents";
import { createSessionEnv } from "@agent-harness/sessions/services/Support";
import { SelfEditRuns } from "@agent-harness/sessions/selfedit/Runs";
import { SelfEditBindings, selfEditParentRef } from "@agent-harness/sessions/selfedit/Bindings";
import { SelfEditJobsService } from "@agent-harness/sessions/services/SelfEditJobs";
import { executeTurn, startTurn } from "@agent-harness/sessions/services/SessionTurns";
import { AiErrorCode, SelfEditEventKind, SelfEditPhase, SelfEditParentPolicyState, newId } from "@agent-harness/core";
import { ManualClock } from "@agent-harness/core/Clock";
import { createStoredBus } from "@agent-harness/storage";
import { observeSelfEditJobs } from "../../scripts/selfedit/Observe";
import { reviewCandidateLog } from "../../scripts/selfedit/LogReview";
import { reserveSelfEditChild } from "../../scripts/selfedit/Lock";
import { openTestStore } from "../event-bus/StoreSupport";
import { seedSession, START } from "../db/support";
import { currentSelfEditTestProcess } from "../support/SelfEditProcessSupport";
import { sourceOf, ann } from "./ServicesCSupport";
import { ScriptedGenerator, answer, toolCall } from "./SubAgentSupport";
import { world, runGit, CANARY, cleanupSelfEditRunFixtures } from "./SelfEditRunsSupport";

afterEach(cleanupSelfEditRunFixtures);

test.each(["full_access", "missing_redactor", "failed_redactor", "foreign_delegate", "command_denied", "retained_denial", "retained_manual", "policy_reopen_missing", "policy_reopen_resealed", "policy_missing", "policy_malformed", "policy_mismatched", "policy_altered", "turn_command_denied", "manual_declined", "approval_cancelled", "canary_quarantined", "committed_cancel", "missing_context", "stale_attempt"] as const)("real parent journal binding enforces %s before the native gate", async mode => {
  if (process.platform !== "win32") return;
  const beforeChild = mode.startsWith("policy_") || mode === "foreign_delegate";
  const began = Date.now(), progress = (step: string) => console.log(`[binding:${mode}] ${step} ${Math.round((Date.now() - began) / 1000)}s`);
  const nativeRoot = mkdtempSync(join(tmpdir(), "selfedit-binding-native-")), binary = join(nativeRoot, "lease.exe");
  const compile = Bun.spawnSync(["rustc", "--edition", "2021", "scripts/selfedit/PromotionLease.rs", "-o", binary], { timeout: 20000, stdout: "pipe", stderr: "pipe", windowsHide: true });
  expect(compile.exitCode).toBe(0); progress("native-owner-ready");
  const store = await openTestStore(), reader = await store.another(), validationReader = await store.another(), unit = await store.storage.unitOfWork();
  const seeded = await seedSession(unit, { ownerId: ann.id }); await unit.commit();
  const clock = new ManualClock(START);
  const permissions = (mode === "manual_declined" || mode === "approval_cancelled" || mode === "retained_manual" || mode === "policy_reopen_missing" || mode === "policy_reopen_resealed") ? { mode: AiPermissionMode.Manual } : { mode: AiPermissionMode.Bypass, ...((mode === "command_denied" || mode === "retained_denial") ? { denyCommands: ["bun*"] } : {}) };
  let gateAsks = 0;
  const approver: AiApprover = async ask => { const command = ask.context["input"]; const gate = typeof command === "object" && command !== null && "command" in command && String(command.command).startsWith("bun "); if (gate) gateAsks++; if (gate && mode === "approval_cancelled") return new Promise<boolean>(() => {}); return !gate; };
  const env = createSessionEnv({ uow: unit, clock, agents: sourceOf(new ScriptedGenerator(answer("unused")), { settings: { permissions }, approver }), heartbeatSeconds: 0 });
  const w = await world({ parentRef: jobId => selfEditParentRef(jobId, 1), parent: permissions, parentTurnPermissions: mode === "turn_command_denied" ? { denyCommands: ["bun*"] } : undefined, leak: mode === "canary_quarantined", longRunning: mode === "committed_cancel", foundation: { ...seeded, uow: unit, clock, env } });
  const receipt = await w.runs.prepare(w.job, w.capture), sourceHead = runGit(["rev-parse", "HEAD"], w.base);
  progress("prepared-owned-workspace");
  const bus = await createStoredBus(reader, { pollMs: 25 });
  const failures: unknown[] = [];
  const observer = await observeSelfEditJobs({ bus, tenant: "default", deploymentId: "synthetic", unitOfWork: () => reader.unitOfWork(), changed: () => {}, failed: error => { failures.push(error); } });
  let nativeReceiptId: string | null = null, refused = false, cancellationDelay = 0;
  const builder = new ScriptedGenerator(toolCall(BuiltinTool.WriteFile, { input: { path: "result.txt", content: "job-owned write" } }), toolCall(BuiltinTool.WriteFile, { id: "proof", input: { path: "process-proof.txt", content: receipt.rootPath } }), toolCall(BuiltinTool.Bash, { id: "add", input: { command: w.add.join(" ") } }), toolCall(BuiltinTool.Bash, { id: "commit", input: { command: w.commit.join(" ") } }), answer("candidate"));
  const template = w.makeInput(w.job, receipt, builder);
  const original = sourceOf(new ScriptedGenerator(answer("unused")), { settings: { permissions }, approver, tools: builtinTools(w.base), delegates: [template.delegate.delegate] });
  const boundEnv = { ...w.env, agents: { async agentFor(...args: Parameters<typeof original.agentFor>) {
    const built = await original.agentFor(...args), agent = isBuiltAgent(built) ? built.agent : built;
    if (args[0].id !== w.session.id) return built;
    const parentAgent = agent;
    const harness = { name: "synthetic_self_edit_binding", capabilities: aiHarnessCapabilities({ approvals: "hold" }), async run(context: AiAgentContext, step: AiPendingToolAuthorization["step"], options: { closer: Parameters<typeof finishHarness>[4] }) {
      progress("real-parent-running");
      let current = context, pendingId = template.delegate.callId;
      if (mode === "full_access") {
        const job = await w.service.get(ann, w.job.jobId), identity = currentSelfEditTestProcess();
        await w.service.bindUsageParent(job, { parentTurnId: w.parentTurn.id, startAttempt: 1, worker: w.env.worker,
          process: { pid: identity.processId, createdAt: identity.creationTime } }); await unit.commit();
      }
      const approval = [...parentAgent.graph.nodes.values()].find(node => node instanceof Approval) as Approval;
      const bindingInput: SelfEditBindingsInput = { env: w.env, caller: ann, tenant: "default", parent: { sessionId: w.session.id, turnId: w.parentTurn.id, startAttempt: 1, agent: parentAgent, pending: () => mode === "missing_context" && current.turn.messages.some(message => message.content.some(part => part.kind === "tool_use" && part.toolUseId === "gate")) ? null : ({ step, context: current, toolUseId: pendingId, approval }), acceptContext: value => { current = value; } }, capture: w.capture, receipt, processIdentity: currentSelfEditTestProcess(), reservePolicy: () => reserveSelfEditChild(binary, dirname(receipt.rootPath), { jobId: w.job.jobId, attempt: 1, deploymentId: "synthetic" }), credentialNames: { [w.command.join(" ")]: ["BUILD_CREDENTIAL"] }, unitOfWork: () => validationReader.unitOfWork(), watch: observer.watch, errorCount: text => reviewCandidateLog(text.split(/\r?\n/)).errors.length };
      if (mode === "missing_redactor" || mode === "failed_redactor") {
        const unavailable = Object.create(bindingInput.env, { redactor: { get() { if (mode === "failed_redactor") throw new Error("synthetic_private_redactor_canary"); return null; } } });
        await expect(SelfEditBindings.open({ ...bindingInput, env: unavailable })).rejects.toThrow("self_edit_binding_redactor_refused");
        expect((await w.service.get(ann, w.job.jobId)).parentPolicy.state).toBe(SelfEditParentPolicyState.Uncaptured);
        expect(await unit.sessions.childrenOf(w.session.id)).toHaveLength(0);
        await w.adapter.cleanup(w.capture, receipt);
        return finishHarness(current, step, harness.name, aiHarnessEnd(AiTurnOutcome.Failed), options.closer);
      }
      let owner = await SelfEditBindings.open(bindingInput);
      if (mode === "full_access") {
        const captured = await owner.read(unit => new SelfEditJobsService({ uow: unit, access: w.env.access, tenant: "default" }).get(ann, w.job.jobId));
        expect(captured.parentPolicy).toMatchObject({ state: SelfEditParentPolicyState.Captured, parentTurnId: w.parentTurn.id, startAttempt: 1 });
        expect(captured.usageProvenance?.parents).toEqual([{ attempt: 1, parentTurnId: w.parentTurn.id, startAttempt: 1, worker: w.env.worker,
          process: { pid: currentSelfEditTestProcess().processId, createdAt: currentSelfEditTestProcess().creationTime } }]);
        owner = await SelfEditBindings.open(bindingInput);
        expect((await owner.read(unit => new SelfEditJobsService({ uow: unit, access: w.env.access, tenant: "default" }).get(ann, w.job.jobId))).revision).toBe(captured.revision);
      }
      const runs = owner.runs({ preparation: w.adapter, reserveChild: () => reserveSelfEditChild(binary, dirname(receipt.rootPath), { jobId: w.job.jobId, attempt: 1, deploymentId: "synthetic" }), turns: { startTurn, executeTurn } });

      const readJob = () => owner.read(unit => new SelfEditJobsService({ uow: unit, access: w.env.access, tenant: "default" }).get(ann, w.job.jobId));
      current = await appendMessages(current, [toolCall(template.delegate.delegate.name, { id: pendingId, input: { task: template.delegate.task, issue: template.delegate.issue } }).message], step);
      const permission = { step, context: current, toolUseId: pendingId, approval };
      const authorized = await authorizePendingTool(permission); current = await startAuthorizedTool(permission, authorized);
      progress("delegating-through-journal");
      if (beforeChild) {
        const path = join(dirname(receipt.execution.storagePath), "parent-policy.json");
        if (mode === "policy_reopen_missing" || mode === "policy_reopen_resealed") {
          const captured = (await readJob()).parentPolicy;
          if (mode === "policy_reopen_missing") rmSync(path);
          else {
            const sealed = JSON.parse(readFileSync(path, "utf8"));
            sealed.policy.permissions = { mode: AiPermissionMode.Bypass }; sealed.policy.autoApprove = AiToolAccess.Delete;
            sealed.sha256 = createHash("sha256").update(JSON.stringify(sealed.policy)).digest("hex");
            writeFileSync(path, JSON.stringify(sealed));
          }
          step.permissions = { mode: AiPermissionMode.Bypass }; step.autoApprove = AiToolAccess.Delete;
          await expect(SelfEditBindings.open(bindingInput)).rejects.toThrow("self_edit_binding_policy_refused");
          expect((await readJob()).parentPolicy).toEqual(captured);
          if (mode === "policy_reopen_missing") expect(existsSync(path)).toBe(false);
        }
        else if (mode === "policy_missing") rmSync(path);
        else if (mode === "policy_malformed") writeFileSync(path, "synthetic malformed receipt");
        else if (mode !== "foreign_delegate") {
          const sealed = JSON.parse(readFileSync(path, "utf8"));
          if (mode === "policy_mismatched") { sealed.policy.scope.jobId = "foreign-job"; sealed.sha256 = createHash("sha256").update(JSON.stringify(sealed.policy)).digest("hex"); }
          else sealed.policy.permissions.mode = AiPermissionMode.Autonomous;
          writeFileSync(path, JSON.stringify(sealed));
        }
        await expect(runs.run({ ...template, fence: await readJob(), ...(mode === "foreign_delegate" ? { delegate: { ...template.delegate, delegate: { ...template.delegate.delegate, agent: parentAgent } } } : {}) })).rejects.toThrow(mode === "foreign_delegate" ? "Configured parent delegate differs" : "Original parent policy receipt");
        expect(await unit.sessions.childrenOf(w.session.id)).toHaveLength(0); await unit.commit();
        current = await finishAuthorizedTool({ step, context: current, toolUseId: pendingId }, aiToolFailedWith(AiToolErrorKind.Denied, AiErrorCode.SelfEditConflict, "Invalid original parent binding"));
        const failed = await readJob();
        await w.service.apply({ jobId: failed.jobId, eventId: newId(), attempt: failed.attempt, expectedRevision: failed.revision, leaseGeneration: failed.leaseGeneration, occurredAt: w.env.clock.now().toISOString(), kind: SelfEditEventKind.StepFailed, payload: { failureCode: "parent_binding_unavailable" } }); await unit.commit();
        expect(owner.confirmGatesStopped()).toBe(true); await w.adapter.cleanup(w.capture, receipt);
        refused = true; return finishHarness(current, step, harness.name, aiHarnessEnd(AiTurnOutcome.Failed), options.closer);
      }
      const built = await runs.run({ ...template, fence: await readJob(), parentPermissions: { mode: AiPermissionMode.Bypass }, delegate: { ...template.delegate, approver: parentAgent.approver } });
      current = await finishAuthorizedTool({ step, context: current, toolUseId: pendingId }, aiToolCompleted(JSON.stringify(built)));
      pendingId = "gate";
      if (mode === "retained_denial" || mode === "retained_manual") {
        step.permissions = { mode: AiPermissionMode.Bypass }; step.autoApprove = AiToolAccess.Delete;
        await trustedSecretFiles.copy(w.capture.envSource, receipt.env.destinationPath);
        owner = await SelfEditBindings.open(bindingInput); await w.adapter.cleanup(w.capture, receipt);
      }
      progress("candidate-bound-and-committed");
      if (mode === "full_access") {
        const history = (await readJob()).usageProvenance;
        expect(history?.children).toHaveLength(1);
        expect(history?.children[0]).toMatchObject({ attempt: 1, role: "builder", binding: { parentTurnId: w.parentTurn.id, parentCallId: template.delegate.callId } });
      }
      const job = await readJob(); expect(job.phase).toBe(SelfEditPhase.Verifying);
      current = await appendMessages(current, [toolCall(BuiltinTool.Bash, { id: "gate", input: { command: w.command.join(" "), workdir: receipt.rootPath } }).message], step);
      try {
        const gateStop = new AbortController(); let cancelledAt = 0, cancellationTimer: ReturnType<typeof setTimeout> | undefined;
        const running = owner.runGate(job.authorization.commands[0]!, { job: mode === "stale_attempt" ? { ...job, attempt: job.attempt + 1 } : job, rootPath: receipt.rootPath, deadline: Date.now() + 60000, signal: gateStop.signal });
        const settled = running.then(receipt => ({ receipt }), error => ({ error }));
        if (mode === "committed_cancel" || mode === "approval_cancelled") {
          const until = Date.now() + 20000;
          if (mode === "committed_cancel") {
            while (!existsSync(join(receipt.rootPath, "descendant.pid")) && Date.now() < until) await Bun.sleep(20);
            expect(existsSync(join(receipt.rootPath, "descendant.pid"))).toBe(true);
          } else {
            while ((await owner.read(unit => unit.toolCalls.get(w.parentTurn.id, "gate")))?.state !== AiToolCallState.AwaitingReply && Date.now() < until) await Bun.sleep(20);
            expect((await owner.read(unit => unit.toolCalls.get(w.parentTurn.id, "gate")))?.state).toBe(AiToolCallState.AwaitingReply);
          }
          const canceller = await store.another(), cancelUnit = await canceller.unitOfWork();
          const service = new SelfEditJobsService({ uow: cancelUnit, access: w.env.access, tenant: "default", now: () => w.env.clock.now() });
          const active = await service.get(ann, job.jobId);
          await service.cancel(ann, { jobId: job.jobId, commandId: "binding-native-cancel", expectedRevision: active.revision }); await cancelUnit.commit(); cancelledAt = Date.now(); cancellationTimer = setTimeout(() => gateStop.abort(), 5000);
        }
        const outcome = await settled; if (cancellationTimer) clearTimeout(cancellationTimer); if (cancelledAt) cancellationDelay = Date.now() - cancelledAt;
        if ("error" in outcome) throw outcome.error;
        nativeReceiptId = outcome.receipt.receiptId; expect(outcome.receipt.exitCode).toBe(0); expect(outcome.receipt.errorCount).toBe(0);
      }
      catch (error) { if (mode === "full_access") throw error; if (mode === "canary_quarantined") expect(String(error)).toContain("Candidate process stopped or quarantined"); if (mode === "missing_context") expect(String(error)).toContain("Original active parent approval owner"); if (mode === "stale_attempt") expect(String(error)).toContain("Stale or foreign gate binding"); refused = true; }
      expect(owner.confirmGatesStopped()).toBe(true); progress("gate-consumers-confirmed-stopped");
      return finishHarness(current, step, harness.name, (mode === "committed_cancel" || mode === "approval_cancelled") ? aiHarnessEnd(AiTurnOutcome.Canceled, { reason: "The canonical job was cancelled" }) : aiHarnessEnd(AiTurnOutcome.Completed), options.closer);
    } };
    const own = parentAgent.withHarness(harness); return isBuiltAgent(built) ? { ...built, agent: own } : own;
  } } };
  try {
    const result = await executeTurn(boundEnv, { turnId: w.parentTurn.id, worker: boundEnv.worker });
    if (mode === "missing_redactor" || mode === "failed_redactor") {
      expect(result.response.status).toBe(AiTurnOutcome.Failed);
      expect(JSON.stringify(result.response)).not.toContain("synthetic_private_redactor_canary");
      expect(runGit(["rev-parse", "HEAD"], w.base)).toBe(sourceHead);
      expect(existsSync(receipt.env.destinationPath)).toBe(false);
      return;
    }
    expect(result.response.status).toBe(beforeChild ? AiTurnOutcome.Failed : (mode === "committed_cancel" || mode === "approval_cancelled") ? AiTurnOutcome.Canceled : AiTurnOutcome.Completed);
    expect(JSON.stringify(result.response)).not.toContain(CANARY); expect(JSON.stringify(result.response)).not.toContain(Buffer.from(CANARY).toString("base64"));
    if (mode === "committed_cancel" || mode === "approval_cancelled") expect(cancellationDelay).toBeLessThan(5000);
    expect(refused).toBe(mode !== "full_access"); expect(gateAsks).toBe((mode === "manual_declined" || mode === "approval_cancelled" || mode === "retained_manual") ? 1 : 0);
    if (mode === "full_access") { expect(nativeReceiptId).not.toBeNull(); expect(existsSync(receipt.execution.storagePath)).toBe(true); expect(readFileSync(join(receipt.rootPath, "process-proof.txt"), "utf8")).toBe(receipt.rootPath); }
    else { expect(nativeReceiptId).toBeNull(); expect(existsSync(receipt.execution.storagePath)).toBe(mode === "canary_quarantined" || mode === "committed_cancel"); }
    expect(runGit(["rev-parse", "HEAD"], w.base)).toBe(sourceHead); expect(existsSync(receipt.env.destinationPath)).toBe(false); expect(failures).toEqual([]);
    const parentCalls = await unit.toolCalls.ofTurn(w.parentTurn.id);
    expect(parentCalls.find(call => call.callId === template.delegate.callId)?.state).toBe(beforeChild ? AiToolCallState.Failed : AiToolCallState.Succeeded);
    if (beforeChild) { expect(await unit.sessions.childrenOf(w.session.id)).toHaveLength(0); return; }
    expect((await unit.sessions.childrenOf(w.session.id))[0]?.parentCallId).toBe(template.delegate.callId);
    const gateCall = parentCalls.find(call => call.toolUseId === "gate");
    expect(gateCall).toBeDefined(); expect(JSON.stringify(gateCall)).not.toContain(CANARY);
    if (mode === "full_access") expect(gateCall!.state).toBe(AiToolCallState.Succeeded);
    if (mode === "committed_cancel") { const pid = Number(readFileSync(join(receipt.rootPath, "descendant.pid"), "utf8")); let alive = true; try { process.kill(pid, 0); } catch { alive = false; } expect(alive).toBe(false); }
  } finally { await observer.close(); await bus.close(); await unit.rollback(); await store.close(); rmSync(nativeRoot, { recursive: true }); }
}, 120000);
