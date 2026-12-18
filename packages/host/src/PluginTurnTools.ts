/**
 * The host's part of plugin turn tools (`docs/PLUGIN_CAPABILITIES.md`, "Turn tools"): at each turn start the factories of the kernel's
 * `turnTools` registry run, and the tools they return are one more source of the turn's tool union. Default closed: a plugin without
 * `turn_tools` has no entry (the registry gate refused it) and is skipped here. A factory that throws or is too slow offers nothing for
 * that turn and never fails the turn. A tool name that a core tool, another source or an earlier plugin already has is not offered
 * (never shadowed). `aclose` runs every cleanup once: the agent closes its turn tools at the end, on cancel and on failure.
 */

import { AiToolErrorKind, aiToolFailedWith } from "@agent-harness/agent";
import type { AiToolInvocation, AiToolList, AiToolOutcome, AiToolSpec, IAiToolRuntime } from "@agent-harness/agent";
import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import { PluginCapability, PluginStatus, PluginTrust } from "@agent-harness/kernel";
import type { IKernel, TurnServices, TurnToolsResult } from "@agent-harness/kernel";

/** Time a plugin's factory may take, by default and at most. */
export const TURN_TOOLS_TIMEOUT_MS = 2000;
export const TURN_TOOLS_MAX_TIMEOUT_MS = 5000;

export interface PluginTurnToolsOptions {
  readonly turnId?: string;
  /** Factory timeout in ms; clamped to the hard maximum. */
  readonly timeoutMs?: number;
  /** The global kill (`pluginHooks: false`): with it false only bundled plugins offer tools. */
  readonly enabled?: () => boolean;
  /** Tool names other sources of the turn already serve (never shadowed). */
  readonly reserved?: ReadonlySet<string>;
  /** Told why a plugin's tools were left out of the turn (`plugin:<id>` and a reason). */
  readonly log?: (source: string, reason: string) => void;
}

export interface PluggedTools {
  readonly runtime: IAiToolRuntime | undefined;
  /** Tool name to plugin id, filled as the tools are listed (provenance). */
  readonly owners: ReadonlyMap<string, string>;
}

interface Held {
  readonly owner: string;
  readonly runtime: IAiToolRuntime;
  readonly cleanup?: () => void | Promise<void>;
}

/** The plugin tools of one turn as one runtime: filters what a plugin may not offer, routes calls, cleans up once. */
class PluggedRuntime implements IAiToolRuntime {
  readonly name = "plugin-turn-tools";
  private readonly routes = new Map<string, Held>();
  private closed = false;

  constructor(
    private readonly held: readonly Held[],
    readonly owners: Map<string, string>,
    private readonly reserved: ReadonlySet<string>,
    private readonly controller: AbortController,
    private readonly log: (source: string, reason: string) => void,
  ) {}

  async open(): Promise<this> {
    for (const one of this.held) {
      await one.runtime.open?.().catch((error: unknown) => this.log(`plugin:${one.owner}`, `open failed: ${String(error)}`));
    }
    return this;
  }

  async tools(enabled: AiToolList): Promise<AiToolSpec[]> {
    const listed: AiToolSpec[] = [];
    this.routes.clear();
    this.owners.clear();
    for (const one of this.held) {
      let specs: AiToolSpec[];
      try {
        specs = await one.runtime.tools(enabled);
      } catch (error) {
        this.log(`plugin:${one.owner}`, `tools failed: ${String(error)}`);
        continue;
      }
      for (const spec of specs) {
        const name = spec.tool.name;
        if (name === "" || this.reserved.has(name) || this.routes.has(name)) {
          this.log(`plugin:${one.owner}`, `tool "${name}" not offered: empty or already served`);
          continue;
        }
        this.routes.set(name, one);
        this.owners.set(name, one.owner);
        listed.push(spec);
      }
    }
    return listed;
  }

  async invoke(call: AiToolInvocation): Promise<AiToolOutcome> {
    if (!this.routes.has(call.tool)) {
      await this.tools(call.enabled);
    }
    const route = this.routes.get(call.tool);
    if (route === undefined) {
      return aiToolFailedWith(AiToolErrorKind.Denied, AiErrorCode.UnknownTool, `no plugin tool '${call.tool}' this turn`, false);
    }
    return route.runtime.invoke(call);
  }

  unasked(call: Parameters<NonNullable<IAiToolRuntime["unasked"]>>[0]): boolean {
    return this.routes.get(call.tool)?.runtime.unasked?.(call) === true;
  }

  /** Every cleanup once (each guarded), then the inner runtimes. */
  async aclose(): Promise<void> {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.controller.abort();
    for (const one of this.held) {
      try {
        await one.cleanup?.();
      } catch (error) {
        this.log(`plugin:${one.owner}`, `cleanup failed: ${String(error)}`);
      }
      await one.runtime.aclose?.().catch(() => undefined);
    }
  }
}

function asRuntime(value: unknown): IAiToolRuntime {
  return value as IAiToolRuntime;
}

/** Run one factory with a timeout; a late result is cleaned up at once. Returns undefined for nothing offered. */
async function runFactory(
  factory: () => TurnToolsResult | undefined | Promise<TurnToolsResult | undefined>,
  ms: number,
  abort: () => void,
): Promise<TurnToolsResult | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let late = false;
  const work = Promise.resolve().then(factory);
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      late = true;
      abort();
      reject(new Error(`factory exceeded ${ms} ms`));
    }, ms);
  });
  try {
    return await Promise.race([work, timeout]);
  } finally {
    clearTimeout(timer);
    if (late) {
      void work.then(async (result) => {
        await result?.cleanup?.();
        await asRuntime(result?.tools).aclose?.();
      }).catch(() => undefined);
    }
  }
}

/**
 * Build the plugin tools of one turn of `session`. For each `turnTools` row in install order whose owner may offer them now, run the
 * factory with a narrow `TurnServices` (never the host or the kernel root). No tools: `runtime` is undefined.
 */
export async function pluginTurnTools(kernel: Pick<IKernel, "root" | "snapshot">, session: { readonly id: string }, options: PluginTurnToolsOptions = {}): Promise<PluggedTools> {
  const log = options.log ?? (() => undefined);
  const ms = Math.min(Math.max(1, options.timeoutMs ?? TURN_TOOLS_TIMEOUT_MS), TURN_TOOLS_MAX_TIMEOUT_MS);
  const plugins = kernel.snapshot().plugins;
  const reserved = new Set<string>([...kernel.root.tools.ids(), ...(options.reserved ?? [])]);
  const controller = new AbortController();
  const held: Held[] = [];
  for (const { id, entry, owner } of kernel.root.turnTools.list()) {
    const row = owner === undefined ? undefined : plugins.find((plugin) => plugin.id === owner);
    // default closed: the plugin must be live, declare turn_tools, and (under the global kill) be bundled
    if (owner === undefined || row === undefined || row.status !== PluginStatus.Active || !row.capabilities.includes(PluginCapability.TurnTools)) {
      continue;
    }
    if (options.enabled?.() === false && row.trust !== PluginTrust.Bundled) {
      continue;
    }
    const callAbort = new AbortController();
    const services: TurnServices = {
      sessionId: session.id,
      ...(options.turnId === undefined ? {} : { turnId: options.turnId }),
      signal: AbortSignal.any([controller.signal, callAbort.signal]),
      log: (message) => log(`plugin:${owner}`, message),
    };
    try {
      const result = await runFactory(() => entry.factory({ id: session.id }, services, services.signal), ms, () => callAbort.abort());
      if (result !== undefined) {
        held.push({ owner, runtime: asRuntime(result.tools), ...(result.cleanup === undefined ? {} : { cleanup: result.cleanup }) });
      }
    } catch (error) {
      log(`plugin:${owner}`, `turn tools "${id}" left out of the turn: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  const owners = new Map<string, string>();
  if (held.length === 0) {
    return { runtime: undefined, owners };
  }
  return { runtime: new PluggedRuntime(held, owners, reserved, controller, log), owners };
}
