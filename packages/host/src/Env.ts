import { type HookDispatcher, AiHarnessRegistry } from "@agent-harness/agent";
import type { AiClient } from "@agent-harness/core";
import type { Context } from "@agent-harness/kernel";
import { liveClock } from "@agent-harness/kernel";
import { hostAgentCatalog } from "./BoundAgent";
import { CodexAppServerHarness, type CodexQuotaObserver } from "@agent-harness/harnesses";
import type { HarnessRouter } from "@agent-harness/plugin-harnesses/Router";
import type { IAgentSource, ICommandGate, ISessionUnitOfWork } from "@agent-harness/sessions";
import type { ITurnFeed } from "@agent-harness/sessions";
import type { MemoryEmbedding, SessionEnv, TurnWakeups } from "@agent-harness/sessions/services";
import type { MemorySearchHost } from "@agent-harness/sessions/MemoryQuery";
import type { HostAgentRuntime } from "./HostAgentRuntime";
import type { HostSeams } from "./HostSeams";
import type { HostSecrets } from "./HostSecrets";
import { selfEditCandidatePlugins } from "./selfedit/CandidatePlugins";

export type EnvFixed = {
  readonly worker: string;
  readonly beginCleanupActivity?: SessionEnv["beginCleanupActivity"];
  readonly codexQuotaObserver?: CodexQuotaObserver;
  readonly agents: IAgentSource | null;
  readonly turnWorkflow?: SessionEnv["turnWorkflow"];
  readonly projectTitleForSession?: SessionEnv["projectTitleForSession"];
  readonly cancelPollSeconds: number;
  readonly heartbeatSeconds: number;
  readonly feed: ITurnFeed | null;
  readonly wakeups: TurnWakeups | null;
  readonly onRequestExpired: SessionEnv["onRequestExpired"];
  readonly onQueueEvent: SessionEnv["onQueueEvent"];
  readonly onTurnPending: SessionEnv["onTurnPending"];
  readonly startCheckpoint?: SessionEnv["startCheckpoint"];
  readonly startFacts?: SessionEnv["startFacts"];
  readonly startTitle?: SessionEnv["startTitle"];
  readonly commands: ICommandGate | null;
  readonly hooks: HookDispatcher | null;
  readonly searchTimeoutSeconds: number | null;
  readonly taskFolders?: SessionEnv["taskFolders"];
  readonly workspaceProbe?: SessionEnv["workspaceProbe"];
  readonly client: AiClient;
  readonly openAssignmentUnit: () => ISessionUnitOfWork;
  readonly openUnitNow: () => (() => ISessionUnitOfWork) | null;
  /** Narrow seam contract wired by the host composition root (SeamBindings). */
  readonly seams: HostSeams;
  /** Narrow secrets contract wired by the host composition root (SecretBindings). */
  readonly secrets: HostSecrets;
  /** Narrow agent runtime contract wired by the host composition root (AgentRuntimeBindings). */
  readonly agentRuntime: HostAgentRuntime;
};

const identity = (text: string): string => text;

class MountedHarnesses extends AiHarnessRegistry {
  constructor(private readonly ctx: Context, private readonly codexQuotaObserver: CodexQuotaObserver | undefined) {
    super();
  }

  private router(): HarnessRouter | undefined {
    return this.ctx.get("harnessRouter") as HarnessRouter | undefined;
  }

  override has(name: string): boolean {
    const router = this.router();
    if (router === undefined) {
      return AiHarnessRegistry.default().has(name);
    }
    try {
      router.route(name);
      return true;
    } catch {
      return false;
    }
  }

  override names(): string[] {
    return this.router()?.ids() ?? AiHarnessRegistry.default().names();
  }

  override get(name: string): ReturnType<AiHarnessRegistry["get"]> {
    const router = this.router();
    return router === undefined ? AiHarnessRegistry.default().get(name) : router.legacyRegistry().get(router.route(name).id);
  }

  override build(name: string, options: Readonly<Record<string, unknown>> = {}): ReturnType<AiHarnessRegistry["build"]> {
    const router = this.router();
    const harness = router === undefined ? AiHarnessRegistry.default().build(name, options) : router.legacyRegistry().build(router.route(name).id, options);
    if (harness instanceof CodexAppServerHarness && this.codexQuotaObserver !== undefined) harness.observeAccountUsage(this.codexQuotaObserver);
    return harness;
  }
}

export function liveSessionEnv(
  ctx: Context,
  uow: ISessionUnitOfWork,
  fixed: EnvFixed,
  overrides: Partial<SessionEnv> = {},
): SessionEnv {
  const clock = liveClock(ctx);
  const { seams } = fixed;
  const secretTools = fixed.secrets;
  const scrubbed = (text: string): string => secretTools.redactor(ctx)?.scrub(text) ?? text;
  const embedding = seams.embedding(ctx);
  const harnesses = new MountedHarnesses(ctx, fixed.codexQuotaObserver);
  const access = seams.access(ctx);
  const prompts = fixed.agentRuntime.promptSource(ctx);
  const env: SessionEnv = {
    uow,
    clock,
    harnesses,
    access,
    prompts,
    client: fixed.client,
    agents: fixed.agents,
    turnWorkflow: fixed.turnWorkflow,
    projectTitleForSession: fixed.projectTitleForSession,
    agentCatalog: hostAgentCatalog(ctx),
    cancelPollSeconds: fixed.cancelPollSeconds,
    heartbeatSeconds: fixed.heartbeatSeconds,
    feed: fixed.feed,
    wakeups: fixed.wakeups,
    onRequestExpired: fixed.onRequestExpired,
    onQueueEvent: fixed.onQueueEvent,
    onTurnPending: fixed.onTurnPending,
    startCheckpoint: fixed.startCheckpoint,
    startFacts: fixed.startFacts,
    startTitle: fixed.startTitle,
    commands: fixed.commands,
    taskFolders: fixed.taskFolders ?? null,
    workspaceProbe: fixed.workspaceProbe ?? null,
    worker: fixed.worker,
    ...(fixed.beginCleanupActivity === undefined ? {} : { beginCleanupActivity: fixed.beginCleanupActivity }),
    selfEditCandidatePlugins,
    scrubText: (text: string) => secretTools.scrub(scrubbed(text)).text,
    get assignmentLifecycle() {
      return ((ctx.get("taskBoard")?.assignment ?? ctx.get("taskBoard")?.delegation) as SessionEnv["assignmentLifecycle"]) ?? null;
    },
    openAssignmentUnit: fixed.openAssignmentUnit,
    get openUnit() {
      return fixed.openUnitNow();
    },
    get trace() {
      const trace = seams.trace(ctx);
      return trace === null || secretTools.redactor(ctx) === null ? trace : { ...trace, redact: (line: string) => (trace.redact ?? identity)(scrubbed(line)) };
    },
    get secrets() {
      return secretTools.store(ctx);
    },
    get redactor() {
      return secretTools.redactor(ctx);
    },
    get files() {
      return seams.files(ctx);
    },
    get extractors() {
      return seams.extractors(ctx);
    },
    get screen() {
      const screen = seams.screen(ctx);
      return screen === null || secretTools.redactor(ctx) === null ? screen : (text: string) => screen(scrubbed(text));
    },
    get hooks() {
      return fixed.hooks;
    },
    get searchEmbedding(): MemoryEmbedding | null {
      return embedding();
    },
    get memory(): MemorySearchHost {
      return {
        get embedding() {
          return embedding();
        },
        client: fixed.client,
        ...(fixed.searchTimeoutSeconds === null ? {} : { timeout: fixed.searchTimeoutSeconds }),
      };
    },
  };
  return Object.defineProperties(env, Object.fromEntries(Object.entries(overrides).map(([key, value]) => [key, { value, enumerable: true, configurable: true }]))) as SessionEnv;
}
