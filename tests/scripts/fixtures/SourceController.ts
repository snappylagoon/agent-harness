import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { AiAgent, AiPermissionMode, BuiltinTool, builtinTools } from "@agent-harness/agent";
import { AiCallerSchema, SelfEditParentPolicyState, SelfEditPhase, deferred } from "@agent-harness/core";
import type { ChatRequest } from "@agent-harness/core";
import { createHost } from "@agent-harness/host";
import { StaticAgentSource } from "@agent-harness/sessions";
import { runGit } from "@agent-harness/plugin-projects";
import { ProjectService } from "@agent-harness/sessions/services/Projects";
import { ProjectWorkspaceService } from "@agent-harness/sessions/services/ProjectWorkspaces";
import { SelfEditPreparationAdapter } from "@agent-harness/sessions/selfedit";
import { openStorage, createStoredBus } from "@agent-harness/storage";
import { NativePromotionFence, reserveSelfEditChild } from "../../../scripts/selfedit/Lock";
import { observeSelfEditJobs } from "../../../scripts/selfedit/Observe";
import { runSelfEditSource, SELF_EDIT_CONFIGURATION_DIGEST_METADATA, type SelfEditSourceOptions } from "../../../scripts/selfedit/Source";
import { SelfEditArtifactKind } from "../../../scripts/selfedit/Artifacts";
import { ScriptedGenerator, answer, toolCall } from "../../agent/EngineSupport";

const config = JSON.parse(readFileSync(process.argv[2]!, "utf8")) as { database: string; root: string; base: string; nativeBinary: string; jobId: string; projectId: string; projectRoot: string; sessionId: string; result: string; gate: string; failGate?: boolean };
const caller = AiCallerSchema.parse({ id: "ann" });
const add = ["git", "add", "feature.txt"], commit = ["git", "commit", "-qm", "candidate"];
const builder = new AiAgent("fixture_builder", { model: "test:m", tools: builtinTools(config.base), settings: { permissions: { mode: AiPermissionMode.Bypass } },
  client: new ScriptedGenerator(toolCall(BuiltinTool.FileWrite, { input: { op: "write", path: "feature.txt", content: "synthetic source change\n" } }), toolCall(BuiltinTool.Bash, { id: "add", input: { command: add.join(" ") } }), toolCall(BuiltinTool.Bash, { id: "commit", input: { command: commit.join(" ") } }), answer("candidate committed")) });
class Reviewer extends ScriptedGenerator {
  private reply(request: ChatRequest) {
    const user = [...request.messages].reverse().find(message => message.role === "user");
    const content = user?.content;
    const text = typeof content === "string" ? content : Array.isArray(content) ? content.flatMap(part => part.type === "text" ? [part.text] : []).join("\n") : "";
    const start = text.lastIndexOf('{"role":"reviewer"'); if (start < 0) throw new Error("fixture_review_input_missing");
    const pins = JSON.parse(text.slice(start));
    const hasRead = request.messages.some(message => message.role === "tool");
    if (!hasRead) return toolCall(BuiltinTool.FileRead, { id: "read", input: { op: "read", path: "feature.txt" } });
    const { report_fields: _fields, role: _role, ...report } = pins;
    return answer(JSON.stringify({ ...report, accepted: true, unresolved_findings: 0 }));
  }
  override async generate(request: ChatRequest) { return this.reply(request); }
  override async *stream(request: ChatRequest) { yield this.reply(request); }
}
const reviewer = new AiAgent("fixture_reviewer", { model: "test:m", tools: builtinTools(config.base), settings: { permissions: { mode: AiPermissionMode.Bypass } }, client: new Reviewer(answer("unused")) });
let asks = 0;
const agents = new StaticAgentSource((_session, _settings, commitSink) => new AiAgent("fixture_lead", { model: "test:m", client: new ScriptedGenerator(answer("unused")), commit: commitSink,
  tools: builtinTools(config.base), settings: { permissions: { mode: AiPermissionMode.Bypass } }, approver: async () => { asks++; return false; },
  delegates: [{ name: "builder", description: "Synthetic builder fixture.", agent: builder, issue: "required", background: true }, { name: "reviewer", description: "Synthetic read-only reviewer fixture.", agent: reviewer, issue: "required", background: true }] }));
const host = await createHost({ plugins: [
  { id: "clock", module: "@agent-harness/plugin-clock/System" }, { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: config.database } },
  { id: "models", module: "@agent-harness/plugin-models/Inline" }, { id: "fake", module: "@agent-harness/plugin-providers/Fake", options: { replies: ["synthetic"], cycle: true } },
  { id: "own", module: "@agent-harness/plugin-harnesses/AgentHarness" }, { id: "router", module: "@agent-harness/plugin-harnesses/Router" },
] as never, agents, secrets: { providers: ["env"], env: {} }, projects: join(config.root, "projects"), following: true, polling: { heartbeatSeconds: 0 }, loops: { recovery: false, embedding: false, files: false } });
const validation = await openStorage(config.database), eventStorage = await openStorage(config.database);
const bus = await createStoredBus(eventStorage, { pollMs: 25 });
const ready = deferred<void>(), completion = deferred<{ error?: unknown }>();
let observer: Awaited<ReturnType<typeof observeSelfEditJobs>> | undefined;
let source: Promise<unknown> | undefined;
try {
  observer = await observeSelfEditJobs({ bus, tenant: "default", deploymentId: "fixture", unitOfWork: () => eventStorage.unitOfWork(), failed: error => completion.resolve({ error }), changed: job => {
    console.info(`SOURCE ${job.phase} revision=${job.revision}`);
    if (job.jobId !== config.jobId || job.phase !== SelfEditPhase.Requested || source) return;
    source = ready.promise.then(async () => {
      const deploymentRoot = join(config.root, "deployment"), reservation = join(config.root, "preparation-reservation"); mkdirSync(reservation);
      const initial = await NativePromotionFence.acquire(config.nativeBinary, job.target.repoIdentity, deploymentRoot, { jobId: job.jobId, attempt: job.attempt, deploymentId: job.target.deploymentId }); await initial.release();
      const proofRoot = join(deploymentRoot, "proofs"); mkdirSync(proofRoot);
      const workspace = <T>(git: import("@agent-harness/plugin-projects").GitRunner | undefined, action: (service: ProjectWorkspaceService) => Promise<T>) => host.withEnv(env => {
        const projects = new ProjectService({ uow: env.uow, tenant: host.tenant, access: env.access, clock: env.clock, base: host.projectsBase });
        return action(new ProjectWorkspaceService({ uow: env.uow, tenant: host.tenant, access: env.access, clock: env.clock, projects, runGit: git, hooks: null }));
      });
      const preparation = new SelfEditPreparationAdapter({
        git: runGit,
        resolveWorkspace: (projectId, repo) => workspace(undefined, service => service.resolveGitWorkspace(caller, projectId, repo)),
        createWorkspace: (projectId, input, git) => workspace(git, service => service.create(caller, projectId, input)),
        exclusive: async (jobId, action) => { const release = await reserveSelfEditChild(config.nativeBinary, reservation, { jobId, attempt: 1, deploymentId: "fixture" }); try { return await action(); } finally { await release(); } },
        consumersStopped: async jobId => host.withEnv(async env => {
          const current = await env.uow.selfEditJobs.get(host.tenant, jobId);
          if (!current || current.attempt !== 1 || ![SelfEditPhase.Preparing, SelfEditPhase.Editing].some(phase => phase === current.phase)) return false;
          // This is the first source invocation only: the durable unbound slot cannot have authorized a child.
          const unbound = current.phase === SelfEditPhase.Preparing || current.phase === SelfEditPhase.Editing && current.builder.state === "unbound";
          return unbound && (await env.uow.sessions.childrenOf(current.sessionId)).length === 0;
        }),
      });
      const capture = preparation.capture({ jobId: job.jobId, projectId: config.projectId, repoName: "repo", baseCheckout: config.base, baseRef: job.target.baseRef,
        workspacesRoot: join(config.projectRoot, "workspaces"), envSource: join(config.base, ".env"), permittedCredentialNames: ["BUILD_CREDENTIAL"], sameUserExposureAccepted: true,
        syncedExposureAccepted: false, executionMode: job.authorization.executionMode });
      const sourceOptions: SelfEditSourceOptions = { host, jobId: job.jobId, startAttempt: 1, configurationDigest: "c".repeat(64), preparation, capture, validationStorage: validation, watch: observer!.watch,
        nativeBinary: config.nativeBinary, deploymentRoot, proofRoot, builder: "builder", reviewer: "reviewer", artifactRelativePath: "artifact.js", artifactKind: SelfEditArtifactKind.File, credentialNames: {},
        resources: { kind: "disposable_direct" }, policy: { protectedPaths: [], maxUsd: 0, autoApprove: { enabled: true, maxFiles: 10, maxInsertions: 100, allowedPaths: ["feature.txt"] } },
        approval: { publish: async () => { throw new Error("fixture_auto_scope_required"); }, wait: async () => null } };
      const result = await runSelfEditSource(sourceOptions);
      let configurationCollisionRefused = false;
      try { await runSelfEditSource({ ...sourceOptions, configurationDigest: "d".repeat(64) }); }
      catch (error) { configurationCollisionRefused = error instanceof Error && error.message === "self_edit_parent_request_collision"; }
      if (!configurationCollisionRefused) throw new Error("fixture_configuration_collision_accepted");
      const rows = await host.withEnv(async env => ({ parent: await env.uow.turns.byExternalRef(host.tenant, `selfedit:${job.jobId}:1`), children: await env.uow.sessions.childrenOf(job.sessionId) }));
      writeFileSync(config.result, JSON.stringify({ phase: result.phase, callerKind: result.callerKind, parentPolicy: result.parentPolicy, asks, parentState: rows.parent?.state,
        configurationDigest: rows.parent?.metadata[SELF_EDIT_CONFIGURATION_DIGEST_METADATA], configurationCollisionRefused,
        parentCaller: rows.parent?.request["caller"], children: rows.children.map(child => ({ id: child.id, parentTurnId: child.parentTurnId, parentCallId: child.parentCallId })), failure: "failureCode" in result ? result.failureCode : null }));
      if (result.phase !== (config.failGate ? SelfEditPhase.Blocked : SelfEditPhase.Handoff)) throw new Error("fixture_source_outcome_differs");
    }).then(() => completion.resolve({}), error => completion.resolve({ error }));
  } });
  ready.resolve(); const completed = await completion.promise; if (completed.error) throw completed.error;
} finally {
  await observer?.close(); await source?.catch(() => undefined); await bus.close();
  await host.dispose(); await validation.close(); await eventStorage.close();
  const result = existsSync(config.result) ? JSON.parse(readFileSync(config.result, "utf8")) : {};
  writeFileSync(config.result, JSON.stringify({ ...result, sourceResourcesClosed: true }));
}
