import { existsSync, readFileSync, readdirSync, symlinkSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { AiPermissionMode, AiTurnOutcome, BuiltinTool, builtinTools, aiToolCompleted } from "@agent-harness/agent";
import { Approval, appendMessages, authorizePendingTool, startAuthorizedTool, finishAuthorizedTool, finishHarness } from "@agent-harness/agent/ToolAuthorization";
import type { AiAgentContext, AiPendingToolAuthorization } from "@agent-harness/agent/ToolAuthorization";
import { aiHarnessCapabilities } from "@agent-harness/agent/harness/Port";
import { aiHarnessEnd } from "@agent-harness/agent/harness/Signals";
import { SelfEditEventKind as E, SelfEditPhase as P, SelfEditParentPolicyState as PS, SelfEditChildState as CS, newId } from "@agent-harness/core";
import type { SelfEditJob, SelfEditFact } from "@agent-harness/core";
import { SecretRedactor } from "@agent-harness/plugin-secrets";
import { createHost } from "@agent-harness/host";
import { createHostSelfEditPreparation } from "@agent-harness/host/selfedit/Preparation";
import { SelfEditJobsService, startTurn, executeTurn } from "@agent-harness/sessions/services";
import { SelfEditBindings, selfEditParentRef } from "@agent-harness/sessions/selfedit/Bindings";
import { SelfEditRuns, SelfEditRunRole } from "@agent-harness/sessions/selfedit/Runs";
import { observeSelfEditOperation, selfEditProcessIdentity } from "@agent-harness/sessions/selfedit/Process";
import { SelfEditCaptureStore } from "@agent-harness/sessions/selfedit";
import type { SelfEditOperationIntent } from "@agent-harness/sessions/selfedit/Process";
import { isBuiltAgent } from "@agent-harness/sessions/Agents";
import { sessionTurnStateTerminal, HELD_TURN_STATES } from "@agent-harness/sessions/records/Turn";
import { openStorage, MULTI_PROCESS } from "@agent-harness/storage/Storage";
import { observeSelfEditJobs } from "../../scripts/selfedit/Observe";
import { reserveSelfEditChild } from "../../scripts/selfedit/Lock";
import { reviewCandidateLog } from "../../scripts/selfedit/LogReview";
import { CANARY } from "../sessions/SelfEditRunsSupport";
import { sourceOf, ann } from "../sessions/ServicesCSupport";
import { ScriptedGenerator, answer, toolCall, delegateAgent } from "../sessions/SubAgentSupport";

export const RecoveryGrantMode = { Full: "full", Deny: "deny", Ask: "ask" } as const;
const quietOperations = { title: { enabled: false }, memory: { enabled: false }, summaries: { enabled: false } } as const;
export interface RecoveryFixture {
  root: string; url: string; jobId: string; sessionId: string; parentTurnId: string; projectBase: string;
  captureRoot: string; leaseRoot: string; preparationLeaseRoot: string; binary: string; base: string; command: string[]; add: string[]; commit: string[];
  issueNumber: number; controllerDirectory: string; controllerOperation: string; grant: (typeof RecoveryGrantMode)[keyof typeof RecoveryGrantMode]; staleFence: boolean; forgedRecovery: boolean; cancelAfterCleanup: boolean;
}
export function openRecoveryHost(f: Pick<RecoveryFixture, "root" | "url" | "projectBase">) {
  return createHost({ plugins: [
    { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: f.url } },
    { id: "fake", module: "@agent-harness/plugin-providers/Fake", options: { replies: [] } },
    { id: "own", module: "@agent-harness/plugin-harnesses/AgentHarness" },
    { id: "router", module: "@agent-harness/plugin-harnesses/Router" },
  ] as never, projects: f.projectBase, workspaceFolders: join(f.root, "folders.json"), agent: { model: "fake:scripted" }, embedding: "none", loops: { embedding: false, files: false, recovery: false, turns: false } as never });
}
export function fixtureFact(job: SelfEditJob, fact: SelfEditFact) {
  return { ...fact, eventId: newId(), jobId: job.jobId, attempt: job.attempt, expectedRevision: job.revision, leaseGeneration: job.leaseGeneration, occurredAt: new Date().toISOString() };
}
export async function assertRecoveryStopped(f: RecoveryFixture, host: Awaited<ReturnType<typeof openRecoveryHost>>, job: SelfEditJob, initialWorker?: string) {
  const candidate = "checkpoint" in job ? job.checkpoint : job;
  if (initialWorker && ((candidate.phase === P.Requested || candidate.phase === P.Preparing) && job.parentPolicy.state === PS.Uncaptured || candidate.phase === P.Editing && candidate.builder.state === CS.Unbound && job.parentPolicy.state === PS.Captured && job.parentPolicy.parentTurnId === f.parentTurnId)) {
    await host.withEnv(async env => {
      const parent = await env.uow.turns.get(f.parentTurnId);
      if (!parent || !HELD_TURN_STATES.includes(parent.state) || await env.uow.turns.holderOf(parent.id) !== initialWorker || parent.externalRef !== selfEditParentRef(job.jobId, 1) || (await env.uow.sessions.childrenOf(job.sessionId)).length !== 0) throw new Error("Actual initial controller is not the held empty parent");
    });
    return;
  }
  const intent = JSON.parse(readFileSync(join(f.controllerDirectory, `${f.controllerOperation}.intent.json`), "utf8")) as SelfEditOperationIntent;
  if (intent.jobId !== job.jobId || intent.sessionId !== job.sessionId || intent.attempt !== 1 || observeSelfEditOperation(intent, f.controllerDirectory).state !== "stopped") throw new Error("Original controller stop is unconfirmed");
  if (!("candidate" in candidate)) throw new Error("Canonical stopped candidate is unavailable");
  const binding = candidate.candidate.builder;
  await host.withEnv(async env => {
    const child = await env.uow.sessions.get(binding.childSessionId), turn = await env.uow.turns.get(binding.childTurnId), project = await env.uow.sessionProjects.get(binding.childSessionId), parent = await env.uow.turns.get(binding.parentTurnId);
    if (!child || child.parentSessionId !== job.sessionId || child.parentTurnId !== binding.parentTurnId || child.parentCallId !== binding.parentCallId || !turn || !sessionTurnStateTerminal(turn.state) || await env.uow.turns.current(child.id) || !project || project.projectId !== binding.projectId || project.workspace !== binding.workspaceId || !parent || !sessionTurnStateTerminal(parent.state) || (await env.uow.sessions.childrenOf(child.id)).length !== 0) throw new Error("Retained child provenance or stop differs");
  });
  const root = candidate.candidate.workspace.rootPath, directory = join(dirname(root), "storage", "operations");
  const files = readdirSync(directory).filter(name => name.endsWith(".intent.json"));
  if (files.length < 2) throw new Error("Candidate command intents are missing");
  for (const file of files) {
    const operation = JSON.parse(readFileSync(join(directory, file), "utf8")) as SelfEditOperationIntent;
    if (operation.jobId !== job.jobId || operation.attempt !== 1 || operation.sessionId !== binding.childSessionId || observeSelfEditOperation(operation, directory).state !== "stopped") throw new Error("Owned candidate consumer stop is unconfirmed");
  }
}
export async function runRecoveryController(f: RecoveryFixture, first: boolean) {
  const host = await openRecoveryHost(f), validation = await openStorage(f.url, MULTI_PROCESS), observed = await openStorage(f.url, MULTI_PROCESS);
  const bus = await host.bus();
  const observer = await observeSelfEditJobs({ bus, tenant: host.tenant, deploymentId: "synthetic", unitOfWork: () => observed.unitOfWork(), changed: () => {}, failed: () => { throw new Error("Recovery observer failed"); } });
  const read = () => host.withEnv(env => new SelfEditJobsService({ uow: env.uow, access: env.access, tenant: host.tenant }).get(ann, f.jobId));
  const apply = (fact: SelfEditFact) => host.withEnv(async env => { const service = new SelfEditJobsService({ uow: env.uow, access: env.access, tenant: host.tenant }); const job = await service.get(ann, f.jobId); return service.apply(fixtureFact(job, fact)); });
  const permissions = first && f.grant === RecoveryGrantMode.Deny ? { mode: AiPermissionMode.Bypass, denyCommands: ["bun*"] } : first && f.grant === RecoveryGrantMode.Ask ? { mode: AiPermissionMode.Bypass, ask: [BuiltinTool.Bash] } : { mode: AiPermissionMode.Bypass };
  const savedCapture = first ? await new SelfEditCaptureStore(f.captureRoot).load(f.jobId) : null;
  const expectedRoot = savedCapture ? join(savedCapture.workspacesRoot, "selfedit-" + f.jobId, savedCapture.repoName) : "";
  const script = new ScriptedGenerator(toolCall(BuiltinTool.FileWrite, { input: { op: "write", path: "result.txt", content: "owned candidate" } }), toolCall(BuiltinTool.FileWrite, { id: "proof", input: { op: "write", path: "process-proof.txt", content: expectedRoot } }), toolCall(BuiltinTool.Bash, { id: "add", input: { command: f.add.join(" ") } }), toolCall(BuiltinTool.Bash, { id: "commit", input: { command: f.commit.join(" ") } }), answer("candidate"));
  const descriptor = { name: "builder", description: "Synthetic recovery builder", agent: delegateAgent("builder", script, { tools: builtinTools(f.base), settings: { permissions: {}, operations: quietOperations } }) };
  let response: unknown, gateReceipt: unknown, recoveredReceipt: unknown, bindingOpened = false;
  const original = sourceOf(new ScriptedGenerator(answer("unused")), { approver: async request => { const input = request.context["input"]; return first && typeof input === "object" && input !== null && "command" in input && [f.add.join(" "), f.commit.join(" ")].includes(String(input.command)); }, settings: { permissions, operations: quietOperations }, tools: builtinTools(f.base), delegates: [descriptor] });
  const env = await host.env({ redactor: new SecretRedactor(), heartbeatSeconds: 0, agents: { async agentFor(...args: Parameters<typeof original.agentFor>) {
    const built = await original.agentFor(...args), agent = isBuiltAgent(built) ? built.agent : built;
    if (args[0].id !== f.sessionId) return built;
    const harness = { name: "synthetic_recovery_controller", capabilities: aiHarnessCapabilities({ approvals: "hold" }), async run(context: AiAgentContext, step: AiPendingToolAuthorization["step"], options: { closer: Parameters<typeof finishHarness>[4] }) {
      let current = context, pendingId = "";
      const approval = [...agent.graph.nodes.values()].find(node => node instanceof Approval) as Approval;
      const factory = createHostSelfEditPreparation({ host, caller: ann, jobId: f.jobId, captureRoot: f.captureRoot,
        exclusive: async (_job, attempt, action) => { const release = await reserveSelfEditChild(f.binary, f.preparationLeaseRoot, { jobId: f.jobId, attempt, deploymentId: "synthetic" }); try { return await action(); } finally { await release(); } },
        assertStopped: async (job, _capture, receipt) => {
          await assertRecoveryStopped(f, host, job, first ? env.worker : undefined);
          if (!first && f.cancelAfterCleanup && receipt && !existsSync(receipt.env.destinationPath) && env.redactor?.scrub(CANARY) !== CANARY) {
            await host.withEnv(async scope => { const service = new SelfEditJobsService({ uow: scope.uow, access: scope.access, tenant: host.tenant }); const current = await service.get(ann, f.jobId); if (current.phase !== P.Cancelling) await service.cancel(ann, { jobId: f.jobId, commandId: "cancel-after-secret-cleanup", expectedRevision: current.revision }); });
          }
        },
      });
      const identity = selfEditProcessIdentity(), reserve = async () => reserveSelfEditChild(f.binary, f.leaseRoot, { jobId: f.jobId, attempt: (await read()).attempt, deploymentId: "synthetic" });
      let binding: SelfEditBindings | undefined;
      const stage = async (name: string, input: Readonly<Record<string, unknown>>) => { pendingId = newId(); current = await appendMessages(current, [toolCall(name, { id: pendingId, input }).message], step); };
      try {
        const capture = await factory.load();
        const raw = new SelfEditRuns(env, ann, { tenant: host.tenant, preparation: factory.preparation, processIdentity: identity, reserveChild: reserve, turns: { startTurn, executeTurn }, read: work => host.withEnv(scope => work(scope.uow)), watch: observer.watch, confirmConsumersStopped: (child, owner) => binding!.confirmConsumersStopped(child, owner) });
        const expected = await read();
        const recovery = first ? undefined : await factory.recover(capture, f.staleFence ? { ...expected, revision: expected.revision + 1 } : expected);
        const receipt = recovery?.receipt ?? await raw.prepare(await read(), capture); recoveredReceipt = receipt;
        if (first) { const modules = join(receipt.rootPath, "node_modules"); if (!existsSync(modules)) symlinkSync(resolve("node_modules"), modules, "junction"); }
        binding = await SelfEditBindings.open({ env, caller: ann, tenant: host.tenant, parent: { sessionId: f.sessionId, turnId: step.emit.turnId!, startAttempt: first ? 1 : 2, agent, pending: () => ({ step, context: current, toolUseId: pendingId, approval }), acceptContext: value => { current = value; } }, capture, receipt, recovery: f.forgedRecovery && recovery ? structuredClone(recovery) : recovery, processIdentity: identity, reservePolicy: reserve, unitOfWork: () => validation.unitOfWork(), watch: observer.watch, errorCount: text => reviewCandidateLog(text.split(/\r?\n/)).errors.length, credentialNames: { [f.command.join(" ")]: ["BUILD_CREDENTIAL"] } });
        bindingOpened = true;
        if (existsSync(receipt.env.destinationPath) && !first) throw new Error("Recovered env survived before first operation");
        if (first) {
          await stage(descriptor.name, { task: "synthetic recovery candidate", issue: f.issueNumber });
          const permission = { step, context: current, toolUseId: pendingId, approval };
          const authorized = await authorizePendingTool(permission); current = await startAuthorizedTool(permission, authorized);
          const result = await binding.runs({ preparation: factory.preparation, turns: { startTurn, executeTurn }, reserveChild: reserve }).run({ fence: await read(), capture, receipt, role: SelfEditRunRole.Builder, parentTurnId: step.emit.turnId!, parentPermissions: step.permissions ?? {}, credentialNames: {}, delegate: { delegate: descriptor, task: "synthetic recovery candidate", issue: f.issueNumber, callId: pendingId, caller: ann, approver: agent.approver, signal: undefined, instructions: undefined, budget: { maxSteps: 10, maxSeconds: 30 } } });
          current = await finishAuthorizedTool({ step, context: current, toolUseId: pendingId }, aiToolCompleted(JSON.stringify(result)));
          await apply({ kind: E.StepFailed, payload: { failureCode: "synthetic_controller_exit" } });
        } else {
          await stage(BuiltinTool.Bash, { command: f.command.join(" "), workdir: receipt.rootPath });
          gateReceipt = await binding.runGate((await read()).authorization.commands[0]!, { job: await read(), rootPath: receipt.rootPath, deadline: Date.now() + 30000 });
        }
        await binding.read(async () => undefined);
        if (!binding.confirmGatesStopped()) throw new Error("Recovery gate consumers are unconfirmed");
        return finishHarness(current, step, harness.name, first ? aiHarnessEnd(AiTurnOutcome.Failed) : aiHarnessEnd(AiTurnOutcome.Completed), options.closer);
      } catch {
        if (binding) { await binding.read(async () => undefined); if (!binding.confirmGatesStopped()) throw new Error("Recovery failure left consumers unconfirmed"); }
        return finishHarness(current, step, harness.name, aiHarnessEnd(AiTurnOutcome.Failed), options.closer);
      }
    } };
    const own = agent.withHarness(harness); return isBuiltAgent(built) ? { ...built, agent: own } : own;
  } } });
  try {
    const turn = first ? { id: f.parentTurnId } : (await startTurn(env, { caller: ann, sessionId: f.sessionId, externalRef: selfEditParentRef(f.jobId, 2), message: "synthetic recovery reproof" })).turn;
    await env.uow.commit();
    response = (await executeTurn(env, { turnId: turn.id, worker: env.worker })).response;
    return { response, gateReceipt, bindingOpened, receipt: recoveredReceipt, job: await read() };
  } finally { await observer.close(); await env.uow.rollback(); await env.uow[Symbol.asyncDispose](); await validation.close(); await observed.close(); await host.dispose(); }
}
