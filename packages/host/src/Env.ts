import { type HookDispatcher, AiHarnessRegistry } from "@agent-harness/agent";
import type { AiClient } from "@agent-harness/core";
import type { Context } from "@agent-harness/kernel";
import { liveClock } from "@agent-harness/kernel";
import { hostAgentCatalog } from "./BoundAgent";
import { registryPromptSource } from "@agent-harness/plugin-agent";
import { CodexAppServerHarness, type CodexQuotaObserver } from "@agent-harness/harnesses";
import type { HarnessRouter } from "@agent-harness/plugin-harnesses/Router";
import { liveRedactor, liveSecrets, scrubPatterns } from "@agent-harness/plugin-secrets";
import type { IAgentSource, ICommandGate, ISessionUnitOfWork } from "@agent-harness/sessions";
import type { ITurnFeed } from "@agent-harness/sessions/Feed";
import type { MemoryEmbedding, SessionEnv } from "@agent-harness/sessions/services";
import type { MemorySearchHost } from "@agent-harness/sessions/MemoryQuery";
import type { TurnWakeups } from "@agent-harness/sessions/Wakeups";
import type { HostSeams } from "./HostSeams";
import { selfEditCandidatePlugins } from "./selfedit/CandidatePlugins";

export type EnvFixed = {
  readonly worker: string;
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
};

const identity = (text: string): string => text;

function scrubbed(ctx: Context, text: string): string {
  return liveRedactor(ctx)?.scrub(text) ?? text;
}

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
  const embedding = seams.embedding(ctx);
  const harnesses = new MountedHarnesses(ctx, fixed.codexQuotaObserver);
  const access = seams.access(ctx);
  const prompts = registryPromptSource(ctx);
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
    selfEditCandidatePlugins,
    scrubText: (text: string) => scrubPatterns(scrubbed(ctx, text)).text,
    get assignmentLifecycle() {
      return ((ctx.get("taskBoard")?.assignment ?? ctx.get("taskBoard")?.delegation) as SessionEnv["assignmentLifecycle"]) ?? null;
    },
    openAssignmentUnit: fixed.openAssignmentUnit,
    get openUnit() {
      return fixed.openUnitNow();
    },
    get trace() {
      const trace = seams.trace(ctx);
      return trace === null || liveRedactor(ctx) === null ? trace : { ...trace, redact: (line: string) => (trace.redact ?? identity)(scrubbed(ctx, line)) };
    },
    get secrets() {
      return liveSecrets(ctx);
    },
    get redactor() {
      return liveRedactor(ctx);
    },
    get files() {
      return seams.files(ctx);
    },
    get extractors() {
      return seams.extractors(ctx);
    },
    get screen() {
      const screen = seams.screen(ctx);
      return screen === null || liveRedactor(ctx) === null ? screen : (text: string) => screen(scrubbed(ctx, text));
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
