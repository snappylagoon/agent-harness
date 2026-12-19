import { type HookDispatcher, AiHarnessRegistry } from "@agent-harness/agent";
import type { AiClient } from "@agent-harness/core";
import type { Context } from "@agent-harness/kernel";
import { liveClock } from "@agent-harness/kernel";
import { hostAgentCatalog } from "./BoundAgent";
import { registryPromptSource } from "@agent-harness/plugin-agent";
import type { HarnessRouter } from "@agent-harness/plugin-harnesses/Router";
import { liveAccess } from "@agent-harness/plugin-seams/Access";
import { liveEmbedding } from "@agent-harness/plugin-seams/Embedding";
import { liveExtractors } from "@agent-harness/plugin-seams/Extractors";
import { liveFiles } from "@agent-harness/plugin-seams/Files";
import { liveRedactor, liveSecrets, scrubPatterns } from "@agent-harness/plugin-secrets";
import { liveScreen } from "@agent-harness/plugin-seams/Screen";
import { liveTrace } from "@agent-harness/plugin-seams/TraceStore";
import type { IAgentSource, ICommandGate, ISessionUnitOfWork } from "@agent-harness/sessions";
import type { ITurnFeed } from "@agent-harness/sessions/Feed";
import type { MemoryEmbedding, SessionEnv } from "@agent-harness/sessions/services";
import type { MemorySearchHost } from "@agent-harness/sessions/MemoryQuery";
import type { TurnWakeups } from "@agent-harness/sessions/Wakeups";

/** What the host fixes for every env it builds: values, not seams. */
export type EnvFixed = {
  readonly worker: string;
  readonly agents: IAgentSource | null;
  readonly cancelPollSeconds: number;
  readonly heartbeatSeconds: number;
  readonly feed: ITurnFeed | null;
  readonly wakeups: TurnWakeups | null;
  readonly onRequestExpired: SessionEnv["onRequestExpired"];
  readonly onQueueEvent: SessionEnv["onQueueEvent"];
  readonly onTurnPending: SessionEnv["onTurnPending"];
  /** What looks a `/name` up for a message that expands commands (the `commands` registry); null: none. */
  readonly commands: ICommandGate | null;
  /** The deployment's hooks, one dispatcher for the host's life (`createHost({ hooks })`); null: none. */
  readonly hooks: HookDispatcher | null;
  readonly searchTimeoutSeconds: number | null;
  /** Makes the task folder a delegate asks for (`task_folder`); null: none. */
  readonly taskFolders?: SessionEnv["taskFolders"];
  /** Reads the git folders of a session and their branches at a turn's start (the separators `folder_added`, `branch_changed`); null: none. */
  readonly workspaceProbe?: SessionEnv["workspaceProbe"];
  readonly client: AiClient;
  /** The way to open a unit of its own, as the storage allows it now (null: units are shared). Asked at each use. */
  readonly openUnitNow: () => (() => ISessionUnitOfWork) | null;
};

const identity = (text: string): string => text;

/** `text` with the secrets seam's redactor applied, read at the call (a remounted seam is followed). */
function scrubbed(ctx: Context, text: string): string {
  return liveRedactor(ctx)?.scrub(text) ?? text;
}

/**
 * The harnesses of the kernel's `harnesses` registry, asked at each use through the router: a harness a plugin mounts (a CLI)
 * is known to `requireHarness`, and one unmounted is not. With no router mounted, our own loop alone.
 */
class MountedHarnesses extends AiHarnessRegistry {
  constructor(private readonly ctx: Context) {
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
    return router === undefined ? AiHarnessRegistry.default().build(name, options) : router.legacyRegistry().build(router.route(name).id, options);
  }
}

/**
 * A `SessionEnv` over `uow` whose members that come from the registries and seams are getters: read at each use, so a plugin
 * reload (a swapped clock, a new access policy, another embedding, a CLI harness mounted late) is followed, never frozen. Do
 * not spread it to keep it: `{ ...env }` reads every getter once. `overrides` win, as plain values.
 */
export function liveSessionEnv(
  ctx: Context,
  uow: ISessionUnitOfWork,
  fixed: EnvFixed,
  overrides: Partial<SessionEnv> = {},
): SessionEnv {
  const clock = liveClock(ctx);
  const embedding = liveEmbedding(ctx);
  const harnesses = new MountedHarnesses(ctx);
  const access = liveAccess(ctx);
  const prompts = registryPromptSource(ctx);
  const env: SessionEnv = {
    uow,
    clock,
    harnesses,
    access,
    prompts,
    client: fixed.client,
    agents: fixed.agents,
    agentCatalog: hostAgentCatalog(ctx),
    cancelPollSeconds: fixed.cancelPollSeconds,
    heartbeatSeconds: fixed.heartbeatSeconds,
    feed: fixed.feed,
    wakeups: fixed.wakeups,
    onRequestExpired: fixed.onRequestExpired,
    onQueueEvent: fixed.onQueueEvent,
    onTurnPending: fixed.onTurnPending,
    commands: fixed.commands,
    taskFolders: fixed.taskFolders ?? null,
    workspaceProbe: fixed.workspaceProbe ?? null,
    worker: fixed.worker,
    scrubText: (text: string) => scrubPatterns(scrubbed(ctx, text)).text,
    get delegateLifecycle() {
      return (ctx.get("taskBoard")?.delegation as SessionEnv["delegateLifecycle"]) ?? null;
    },
    get openUnit() {
      return fixed.openUnitNow();
    },
    get trace() {
      const trace = liveTrace(ctx);
      // every line the trace writes goes through the secrets redactor first (one place: the write path's own `redact`)
      return trace === null || liveRedactor(ctx) === null ? trace : { ...trace, redact: (line: string) => (trace.redact ?? identity)(scrubbed(ctx, line)) };
    },
    get secrets() {
      return liveSecrets(ctx);
    },
    get redactor() {
      return liveRedactor(ctx);
    },
    get files() {
      return liveFiles(ctx);
    },
    get extractors() {
      return liveExtractors(ctx);
    },
    get screen() {
      const screen = liveScreen(ctx);
      // the configured screen, after the secrets redactor: stored free text never holds a value the store resolved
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
  // an override replaces its member as a plain value; the other members stay live
  return Object.defineProperties(env, Object.fromEntries(Object.entries(overrides).map(([key, value]) => [key, { value, enumerable: true, configurable: true }]))) as SessionEnv;
}
