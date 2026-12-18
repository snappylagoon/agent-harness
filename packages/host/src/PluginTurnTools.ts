/**
 * The host's part of plugin turn tools (`docs/PLUGIN_CAPABILITIES.md`, "Turn tools"): at each turn start the factories of the kernel's
 * `turnTools` registry run, and the tools they return are one more source of the turn's tool union. Default closed: a plugin without
 * `turn_tools` has no entry (the registry gate refused it) and is skipped here. A factory that throws or is too slow offers nothing for
 * that turn and never fails the turn. A tool name that a core tool, another source or an earlier plugin already has is not offered
 * (never shadowed). Each call re-checks the grant: a plugin that no longer holds `turn_tools` (revoked, unmounted, killed) gets
 * `capability_denied` for the next call of the same turn. `aclose` runs every cleanup once, each cleanup and each runtime close bounded
 * by a timeout (a timeout is logged and never holds the end of the turn): the agent closes its turn tools at the end, on cancel and on failure.
 */

import { AiToolErrorKind, aiToolFailedWith } from "@agent-harness/agent";
import type { AiToolInvocation, AiToolList, AiToolOutcome, AiToolSpec, IAiToolRuntime } from "@agent-harness/agent";
import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import { PluginCapability, PluginStatus, PluginTrust } from "@agent-harness/kernel";
import type { IKernel, TurnServices, TurnToolsResult } from "@agent-harness/kernel";

/** Time a plugin's factory may take, by default and at most. */
export const TURN_TOOLS_TIMEOUT_MS = 2000;
export const TURN_TOOLS_MAX_TIMEOUT_MS = 5000;
/** Bound of each cleanup and each runtime close at the end of a turn, by default and at most. */
export const TURN_TOOLS_CLEANUP_TIMEOUT_MS = 5000;

export interface PluginTurnToolsOptions {
  readonly turnId?: string;
  /** Factory timeout in ms; clamped to the hard maximum. */
  readonly timeoutMs?: number;
  /** Bound of each cleanup and runtime close in ms; clamped to `TURN_TOOLS_CLEANUP_TIMEOUT_MS`. */
  readonly cleanupTimeoutMs?: number;
  /** The global kill (`pluginHooks: false`): with it false only bundled plugins offer tools. */
  readonly enabled?: () => boolean;
  /** The agent's `tools.enabled` list: a plugged tool not in it is dropped after the union and refused in a call. Null or unset: no filter. */
  readonly toolsEnabled?: readonly string[] | null;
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

const TIMED_OUT = Symbol("timed out");

/** Run `work` and give up after `ms` (the timer is always cleared). Resolves TIMED_OUT on timeout; rejects when `work` throws. */
async function bounded(work: () => void | Promise<void>, ms: number): Promise<void | typeof TIMED_OUT> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<typeof TIMED_OUT>((resolve) => {
    timer = setTimeout(() => resolve(TIMED_OUT), ms);
  });
  try {
    return await Promise.race([Promise.resolve().then(work), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/** The one predicate of the grant: live, declares `turn_tools`, and under the global kill only bundled. Used at turn start and at each call. */
export function mayOffer(row: { readonly status: string; readonly capabilities: readonly string[]; readonly trust: string } | undefined, enabled: boolean): boolean {
  if (row === undefined || row.status !== PluginStatus.Active || !row.capabilities.includes(PluginCapability.TurnTools)) {
    return false;
  }
  return enabled || row.trust === PluginTrust.Bundled;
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
    private readonly granted: (owner: string) => boolean,
    private readonly cleanupMs: number,
    private readonly toolsEnabled: readonly string[] | null = null,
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
        if (this.toolsEnabled !== null && !this.toolsEnabled.includes(name)) {
          continue;
        }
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
    if (!this.granted(route.owner)) {
      const reason = `plugin '${route.owner}' no longer holds turn_tools`;
      this.log(`plugin:${route.owner}`, reason);
      return aiToolFailedWith(AiToolErrorKind.Denied, AiErrorCode.CapabilityDenied, reason, false);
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
        if ((await bounded(() => one.cleanup?.(), this.cleanupMs)) === TIMED_OUT) {
          this.log(`plugin:${one.owner}`, `cleanup timed out after ${this.cleanupMs} ms`);
        }
      } catch (error) {
        this.log(`plugin:${one.owner}`, `cleanup failed: ${String(error)}`);
      }
      try {
        if ((await bounded(() => one.runtime.aclose?.(), this.cleanupMs)) === TIMED_OUT) {
          this.log(`plugin:${one.owner}`, `close timed out after ${this.cleanupMs} ms`);
        }
      } catch {
        // a failing close never holds the end of the turn
      }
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
  const cleanupMs = Math.min(Math.max(1, options.cleanupTimeoutMs ?? TURN_TOOLS_CLEANUP_TIMEOUT_MS), TURN_TOOLS_CLEANUP_TIMEOUT_MS);
  const plugins = kernel.snapshot().plugins;
  const reserved = new Set<string>([...kernel.root.tools.ids(), ...(options.reserved ?? [])]);
  const controller = new AbortController();
  const held: Held[] = [];
  for (const { id, entry, owner } of kernel.root.turnTools.list()) {
    const row = owner === undefined ? undefined : plugins.find((plugin) => plugin.id === owner);
    // default closed: the plugin must be live, declare turn_tools, and (under the global kill) be bundled
    if (owner === undefined || !mayOffer(row, options.enabled?.() !== false)) {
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
  const granted = (owner: string): boolean => mayOffer(kernel.snapshot().plugins.find((plugin) => plugin.id === owner), options.enabled?.() !== false);
  return { runtime: new PluggedRuntime(held, owners, reserved, controller, log, granted, cleanupMs, options.toolsEnabled ?? null), owners };
}
