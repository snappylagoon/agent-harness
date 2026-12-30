import { setRootModules } from "./Live";
import { Service } from "@snappylagoon/core/cordis";
import type { Runtime } from "@snappylagoon/core";
import type { Context } from "@deepseek-ai/cordis";
import { KernelRuntime } from "./Runtime";
import type { Fiber } from "@deepseek-ai/cordis";
import Loader from "@deepseek-ai/cordis-plugin-loader";
import type { Entry } from "@deepseek-ai/cordis-plugin-loader";
import { existsSync, readdirSync, rmSync, statSync, watch } from "node:fs";
import type { FSWatcher } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { assertNever } from "@agent-harness/protocol/Never";

import { parseCapability } from "./Capabilities";
import type { PluginCapabilityName } from "./Capabilities";
import { REGISTRY_CAPABILITY, capabilityDenied, declaredWires, legacyCapabilitiesWarning, effectiveSetOf, requireCapability, requireHookCapability, trustOfModule } from "./CapabilityCtx";
import type { IDeclaring, IGrantSource, IGuardOptions } from "./CapabilityCtx";
import { loadPluginsConfig, parsePluginsConfig } from "./Config";
import type { IPluginRow, IPluginRowInput } from "./Config";
import { legacyPluginSource } from "./LegacySource";
import {
  KernelDisposedError,
  KernelEventKind,
  KernelPhase,
  KeyedQueue,
  PluginEventKind,
  PluginPhase,
  PluginStatus,
  PluginVia,
  WatchEventKind,
  WatchPhase,
  fiberStatus,
  kernelStep,
  pluginFailedAtStart,
  pluginStart,
  pluginStatus,
  pluginStep,
  watchStep,
} from "./Phases";
import type { PluginEvent, PluginRecord } from "./Phases";
import { KILLED_CAPABILITY, KillStage, SAFE_MODE_REASON, killPlan, safeModeFromEnv } from "./Kill";
import type { IKillHandler, IKillReport } from "./Kill";
import { ProvenanceService } from "./Provenance";
import { setRegisterGate } from "./Registry";
import { PluginTrust, trustFromSource, type RowSource } from "./Trust";
import { Reloader, SwapEventKind } from "./reload/Reloader";
import type { PluginHandle, ReloadResult, SwapEvent } from "./reload/Reloader";
import { hostReleaseOf, normalizeHostReleases } from "./reload/HostReleases";
import type { HostReleaseRoot } from "./reload/HostReleases";
import type { SweepReport } from "./reload/Sweep";
import { REGISTRY_KEYS, REGISTRY_SERVICES } from "./Services";
import type { IAgentExtension, IAgentExtensionsService, IPluginLifecycleService, RegistryKey } from "./Services";
import { setWatching } from "./Watch";

export class MissingExportError extends Error {
  constructor(
    readonly pkg: string,
    readonly exportName: string,
    specifier: string,
  ) {
    super(
      `module "${specifier}": package "${pkg}" does not export "${exportName}"; add it to the "exports" of ${pkg}/package.json, or name a public entry of the package`,
    );
    this.name = "MissingExportError";
  }
}

function missingExport(specifier: string, baseDir: string): { pkg: string; exportName: string } | undefined {
  const match = /^(@[^/]+\/[^/]+|[^@./][^/]*)(?:\/(.+))?$/.exec(specifier);
  if (match === null) {
    return undefined;
  }
  const pkg = match[1]!;
  for (let dir = resolve(baseDir); ; dir = dirname(dir)) {
    if (existsSync(join(dir, "node_modules", pkg, "package.json"))) {
      return { pkg, exportName: match[2] === undefined ? "." : `./${match[2]}` };
    }
    if (dirname(dir) === dir) {
      return undefined;
    }
  }
}

export interface IReloadConfig {
  readonly cacheDir?: string;
  readonly external?: readonly string[];
  readonly shared?: readonly string[];
  readonly sharedModules?: readonly string[];
  readonly debounceMs?: number;
  readonly sweepEvery?: number;
  readonly maxSwapsBeforeRecycle?: number;
  readonly maxRssGrowthMb?: number;
  readonly onResult?: (result: ReloadResult) => void;
  readonly onRecycle?: (reason: string) => void;
}

export interface IBootConfig {
  /** Borrow a Core runtime, or select the retained native rollback path with "legacy". */
  readonly runtime?: Runtime | "legacy";
  readonly plugins: readonly IPluginRowInput[];
  readonly baseUrl?: string;
  /** Exact packaged release folders supplied by the host as official: their entries are trusted and share loaded module identity. */
  readonly hostReleases?: readonly string[];
  readonly builtins?: Readonly<Record<string, unknown>>;
  readonly modules?: Readonly<Record<string, object>>;
  readonly reload?: IReloadConfig;
  readonly grants?: IGrantSource;
  readonly onCapabilityDenied?: (plugin: string, capability: PluginCapabilityName) => void;
  readonly allow?: Readonly<Record<string, readonly string[]>>;
  readonly safeMode?: boolean;
}

export interface IWatchOptions {
  readonly config?: string;
  readonly debounceMs?: number;
  readonly onConfigSync?: (outcome: { readonly error?: string }) => void;
}

export { PluginStatus } from "./Phases";

export interface IPluginSnapshot {
  readonly id: string;
  readonly module: string;
  readonly enabled: boolean;
  readonly status: PluginStatus;
  readonly error?: string;
  readonly provides: readonly string[];
  readonly via: PluginVia;
  readonly capabilities: readonly string[];
  readonly trust: PluginTrust;
  readonly swaps?: number;
  readonly bundle?: string;
  readonly lastReload?: { readonly status: ReloadResult["status"]; readonly error?: string; readonly stage?: ReloadResult["stage"] };
}

export interface IReloadSnapshot {
  readonly swaps: number;
  readonly sweeps: number;
  readonly bundles: number;
  readonly needsRecycle: boolean;
  readonly recycleAdvice?: string;
  readonly watching: boolean;
  readonly lastSweep?: SweepReport;
}

export interface IKernelSnapshot {
  readonly plugins: readonly IPluginSnapshot[];
  readonly services: Readonly<Record<string, string>>;
  readonly registries: Readonly<Record<RegistryKey, readonly { readonly id: string; readonly owner?: string }[]>>;
  readonly reload: IReloadSnapshot;
  readonly configError?: string;
}

export interface IKernel {
  readonly root: Context;
  mount(row: IPluginRowInput): Promise<void>;
  unmount(id: string): Promise<void>;
  replace(id: string, patch?: Partial<Omit<IPluginRowInput, "id">>): Promise<void>;
  sync(rows: readonly IPluginRowInput[]): Promise<void>;
  reload(id: string): Promise<ReloadResult>;
  watch(options?: IWatchOptions): void;
  unwatch(): void;
  sweep(): Promise<SweepReport>;
  snapshot(): IKernelSnapshot;
  lookupGuard(owner: string): IGuardOptions;
  pluginRows(): readonly IPluginRow[];
  safeMode(): boolean;
  registerKillStage(stage: KillStage, handler: IKillHandler): () => void;
  kill(id: string): Promise<IKillReport>;
  setGlobalKill(on: boolean): Promise<void>;
  globalKill(): boolean;
  retainRun(id: string): () => void;
  activeRuns(id: string): number;
  onDrain(id: string, listener: (draining: boolean) => void): () => void;
  dispose(): Promise<void>;
}

const SYNC_LANE = "\0sync";

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function sameJson(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function ownedBy(id: string, handle: PluginHandle): PluginHandle {
  if (typeof handle !== "object" || handle === null) {
    return handle;
  }
  const apply = (ctx: Context, config: unknown): unknown => {
    Object.defineProperty(ctx.fiber, "entry", { value: { id }, configurable: true, writable: true });
    return (handle.apply as (ctx: Context, config: unknown) => unknown)(ctx, config);
  };
  return Object.create(handle, { apply: { value: apply, enumerable: true } }) as PluginHandle;
}

class Kernel implements IKernel {
  private readonly records = new Map<string, PluginRecord>();

  private readonly lastReload = new Map<string, ReloadResult>();

  private readonly lanes = new KeyedQueue();

  private phase: KernelPhase = KernelPhase.Running;

  private readonly killHandlers = new Map<KillStage, Set<IKillHandler>>();

  private killed = false;

  private readonly safe: boolean;

  private disposal: Promise<void> | undefined;

  private readonly reloader: Reloader;

  private readonly baseDir: string;

  private readonly ownCache: string | undefined;

  private sweepCount = 0;

  private sweptAt = 0;

  private lastSweep: SweepReport | undefined;

  private readonly sweeping = new Set<Promise<unknown>>();

  private watchPhase: WatchPhase = WatchPhase.Idle;

  private configError: string | undefined;

  private configWatcher: FSWatcher | undefined;

  private configTimer: ReturnType<typeof setTimeout> | undefined;

  private configQueue: Promise<unknown> = Promise.resolve();

  private readonly releaseGate: () => void;

  private releaseModules: (() => void) | undefined;

  private readonly runCounts = new Map<string, number>();

  private readonly drainListeners = new Map<string, Set<(draining: boolean) => void>>();

  private readonly declared = new Map<string, IDeclaring>();

  private readonly hashes = new Map<string, string>();

  private allow = new Map<string, PluginCapabilityName[]>();

  private setAllow(allow: Readonly<Record<string, readonly string[]>>): void {
    this.allow = new Map(
      Object.entries(allow).map(([id, wires]) => [
        id,
        wires.flatMap((wire) => {
          const parsed = parseCapability(wire);
          return parsed.ok ? [parsed.name] : [];
        }),
      ]),
    );
  }

  private readonly legacyWarned = new Set<string>();

  private declare(id: string, handle: unknown): void {
    const plugin = (typeof handle === "object" && handle !== null && "default" in handle ? (handle as { default: unknown }).default : handle) as IDeclaring | null | undefined;
    this.declared.set(id, { ...(plugin?.capabilities === undefined ? {} : { capabilities: plugin.capabilities }), ...(plugin?.data === undefined ? {} : { data: plugin.data }) });
    if (plugin?.capabilities === undefined && !this.legacyWarned.has(id) && this.trustOf(id) === PluginTrust.Bundled) {
      this.legacyWarned.add(id);
      console.warn(legacyCapabilitiesWarning(id));
    }
  }

  private hostReleaseOf(module: string): string | undefined {
    if (this.hostReleases.length === 0) {
      return undefined;
    }
    let file: string | undefined;
    try {
      file = this.fileOf(module);
    } catch {
      return undefined;
    }
    return file === undefined ? undefined : hostReleaseOf(file, this.hostReleases);
  }

  private trustOf(id: string, rowModule?: string, rowSource?: RowSource): PluginTrust {
    const fromHost = this.caps.grants?.trust?.(id);
    if (fromHost !== undefined) {
      return fromHost;
    }
    const releaseModule = rowModule ?? this.records.get(id)?.row.module;
    if (releaseModule !== undefined && this.hostReleaseOf(releaseModule) !== undefined) {
      return PluginTrust.Bundled;
    }
    const source = rowModule === undefined ? this.records.get(id)?.row.source : rowSource;
    if (source !== undefined) {
      return trustFromSource(source);
    }
    const module = rowModule ?? this.records.get(id)?.row.module;
    if (module === undefined) {
      return PluginTrust.User;
    }
    return this.modules[module] !== undefined ? PluginTrust.Bundled : trustOfModule(module);
  }

  lookupGuard(owner: string): IGuardOptions {
    return {
      pluginId: owner,
      effective: () => this.effectiveOf(owner),
      ...(this.caps.onCapabilityDenied === undefined ? {} : { onDenied: this.caps.onCapabilityDenied }),
    };
  }

  private effectiveOf(id: string): PluginCapabilityName[] {
    const allow = this.allow.get(id);
    const hash = this.hashes.get(id);
    return effectiveSetOf({
      pluginId: id,
      plugin: this.declared.get(id) ?? {},
      trust: this.trustOf(id),
      ...(hash === undefined ? {} : { bundleHash: hash }),
      ...(this.caps.grants === undefined ? {} : { grants: this.caps.grants }),
      ...(allow === undefined ? {} : { operatorAllow: allow }),
    });
  }

  private noteHash(id: string, hash: string | undefined): void {
    if (hash === undefined) {
      return;
    }
    const before = this.hashes.get(id);
    this.hashes.set(id, hash);
    if (before !== undefined && before !== hash) {
      this.caps.grants?.codeChanged?.(id, hash);
    }
  }

  constructor(
    readonly root: Context,
    private readonly loader: Loader,
    private readonly runtime: KernelRuntime,
    baseUrl: string,
    private readonly reloadConfig: IReloadConfig,
    private readonly modules: Readonly<Record<string, object>> = {},
    private readonly caps: Pick<IBootConfig, "grants" | "onCapabilityDenied"> = {},
    allow: Readonly<Record<string, readonly string[]>> = {},
    safeMode: boolean = safeModeFromEnv(),
    private readonly hostReleases: readonly HostReleaseRoot[] = [],
  ) {
    this.safe = safeMode;
    this.setAllow(allow);
    this.baseDir = fileURLToPath(baseUrl);
    this.ownCache =
      reloadConfig.cacheDir === undefined ? join(tmpdir(), `plugin-bundles-${process.pid}-${Math.random().toString(36).slice(2, 8)}`) : undefined;
    this.reloader = new Reloader(root, {
      cacheDir: reloadConfig.cacheDir ?? this.ownCache!,
      ...(reloadConfig.external === undefined ? {} : { external: reloadConfig.external }),
      shared: reloadConfig.shared ?? [join(this.baseDir, "src")],
      ...(reloadConfig.sharedModules === undefined ? {} : { sharedModules: reloadConfig.sharedModules }),
      ...(hostReleases.length === 0 ? {} : { hostReleases: hostReleases.map((release) => release.root) }),
      ...(reloadConfig.debounceMs === undefined ? {} : { debounceMs: reloadConfig.debounceMs }),
      ...(reloadConfig.maxSwapsBeforeRecycle === undefined ? {} : { maxSwapsBeforeRecycle: reloadConfig.maxSwapsBeforeRecycle }),
      ...(reloadConfig.maxRssGrowthMb === undefined ? {} : { maxRssGrowthMb: reloadConfig.maxRssGrowthMb }),
      ...(reloadConfig.onRecycle === undefined ? {} : { onRecycle: reloadConfig.onRecycle }),
      decorate: (id, handle) => {
        this.declare(id, handle);
        return ownedBy(id, handle);
      },
      onResult: (result) => this.reloaded(result),
      onSwap: (id, swap) => this.swapped(id, swap),
      lane: (id, work) => this.lanes.run(id, work),
    });
    this.releaseGate = setRegisterGate(root, (registry, owner, entry) => {
      if (this.killed && this.trustOf(owner) !== PluginTrust.Bundled) {
        const refused = REGISTRY_CAPABILITY[registry as keyof typeof REGISTRY_CAPABILITY] ?? KILLED_CAPABILITY;
        this.caps.onCapabilityDenied?.(owner, refused);
        throw capabilityDenied(owner, refused);
      }
      const options = {
        pluginId: owner,
        effective: () => this.effectiveOf(owner),
        ...(this.caps.onCapabilityDenied === undefined ? {} : { onDenied: this.caps.onCapabilityDenied }),
      };
      if (registry === "hooks") {
        requireHookCapability(options, (entry as { kind?: unknown } | undefined)?.kind === "gate" ? "gate" : "observe");
        return;
      }
      const capability = REGISTRY_CAPABILITY[registry as keyof typeof REGISTRY_CAPABILITY];
      if (capability !== undefined) {
        requireCapability(options, capability);
      }
    });
  }

  private fileOf(module: string): string | undefined {
    if (this.modules[module] !== undefined) {
      return undefined;
    }
    let path: string;
    if (module.startsWith("file:")) {
      path = fileURLToPath(module);
    } else if (isAbsolute(module) || module.startsWith("./") || module.startsWith("../")) {
      path = resolve(this.baseDir, module);
    } else if (!module.startsWith("cordis:")) {
      return this.packageSource(module);
    } else {
      return undefined;
    }
    for (const candidate of [path, `${path}.ts`, join(path, "index.ts")]) {
      if (existsSync(candidate) && statSync(candidate).isFile()) {
        return candidate;
      }
    }
    return legacyPluginSource(path, this.baseDir);
  }

  private isFileRow(module: string): boolean {
    try {
      return this.fileOf(module) !== undefined;
    } catch {
      return false;
    }
  }

  private packageSource(specifier: string): string | undefined {
    let resolved: string;
    try {
      resolved = Bun.resolveSync(specifier, this.baseDir);
    } catch {
      const missing = missingExport(specifier, this.baseDir);
      if (missing !== undefined) {
        throw new MissingExportError(missing.pkg, missing.exportName, specifier);
      }
      return undefined;
    }
    const inModules = resolved.split(/[\/]/).includes("node_modules");
    return !inModules && /.[cm]?tsx?$/.test(resolved) && existsSync(resolved) ? resolved : undefined;
  }

  private assertRunning(what: string): void {
    if (this.phase !== KernelPhase.Running) {
      throw new KernelDisposedError(what);
    }
  }

  private advance(id: string, event: PluginEvent): void {
    const record = this.records.get(id);
    if (record !== undefined) {
      this.records.set(id, pluginStep(record, event));
    }
  }

  private swapped(id: string, swap: SwapEvent): void {
    switch (swap.kind) {
      case SwapEventKind.Started:
        this.advance(id, { kind: PluginEventKind.SwapStarted });
        return;
      case SwapEventKind.Settled:
        this.advance(id, { kind: PluginEventKind.SwapSettled });
        return;
      case SwapEventKind.Lost:
        this.advance(id, { kind: PluginEventKind.SwapLost, error: swap.error });
        return;
      default:
        assertNever(swap, "swap event");
    }
  }

  private reloaded(result: ReloadResult): void {
    if (this.records.has(result.id)) {
      this.lastReload.set(result.id, result);
    }
    if (result.status === "applied" && this.records.has(result.id)) {
      this.noteHash(result.id, this.reloader.infoOf(result.id)?.hash);
    }
    this.reloadConfig.onResult?.(result);
    const every = this.reloadConfig.sweepEvery ?? 25;
    if (every > 0 && result.status === "applied" && result.swaps - this.sweptAt >= every && this.phase === KernelPhase.Running) {
      this.sweptAt = result.swaps;
      const sweep = this.sweep().catch(() => undefined);
      this.sweeping.add(sweep);
      void sweep.then(() => this.sweeping.delete(sweep));
    }
  }

  async reload(id: string): Promise<ReloadResult> {
    this.assertRunning(`reload of "${id}"`);
    return this.lanes.run(id, async () => {
      this.assertRunning(`reload of "${id}"`);
      const record = this.records.get(id);
      if (record === undefined) {
        throw new Error(`plugin "${id}" is not mounted`);
      }
      if (record.via === PluginVia.Reloader && this.reloader.has(id)) {
        return this.reloader.reload(id);
      }
      const started = performance.now();
      await this.replaceNow(id);
      const after = this.records.get(id);
      const failure = after?.phase === PluginPhase.Failed || after?.phase === PluginPhase.Lost ? after.error : this.fiberError(this.entryOf(id)?.fiber);
      return {
        id,
        status: failure === undefined ? "applied" : "failed",
        ...(failure === undefined ? {} : { error: failure }),
        ms: Math.round(performance.now() - started),
        swaps: this.reloader.swaps,
      };
    });
  }

  async sweep(): Promise<SweepReport> {
    const report = await this.reloader.sweep();
    this.sweepCount += 1;
    this.sweptAt = this.reloader.swaps;
    this.lastSweep = report;
    return report;
  }

  watch(options: IWatchOptions = {}): void {
    this.assertRunning("watch");
    this.watchPhase = watchStep(this.watchPhase, WatchEventKind.Watch);
    this.reloader.watch();
    setWatching(this.root, true);
    if (options.config !== undefined && this.configWatcher === undefined) {
      const file = resolve(options.config);
      const debounce = options.debounceMs ?? 80;
      this.configWatcher = watch(dirname(file), (_event, name) => {
        if (name === null || String(name) === basename(file)) {
          clearTimeout(this.configTimer);
          this.configTimer = setTimeout(() => {
            this.configQueue = this.configQueue.then(() => this.syncFile(file, options)).catch(() => undefined);
          }, debounce);
        }
      });
    }
  }

  private async syncFile(file: string, options: IWatchOptions): Promise<void> {
    if (this.phase !== KernelPhase.Running) {
      return;
    }
    try {
      const loaded = loadPluginsConfig(file);
      this.setAllow(loaded.allow);
      await this.sync(loaded.plugins);
      this.configError = undefined;
      options.onConfigSync?.({});
    } catch (error) {
      if (this.phase !== KernelPhase.Running) {
        return;
      }
      this.configError = message(error);
      options.onConfigSync?.({ error: this.configError });
    }
  }

  unwatch(): void {
    this.stopWatching(WatchEventKind.Unwatch);
  }

  private stopWatching(event: typeof WatchEventKind.Unwatch | typeof WatchEventKind.Stop): void {
    this.watchPhase = watchStep(this.watchPhase, event);
    this.reloader.unwatch();
    setWatching(this.root, false);
    clearTimeout(this.configTimer);
    this.configWatcher?.close();
    this.configWatcher = undefined;
  }

  bindModules(modules: Readonly<Record<string, object>>): void {
    this.releaseModules = setRootModules(this.root, modules);
  }

  async mountRegistries(): Promise<void> {
    for (const key of REGISTRY_KEYS) {
      // The assignable-agents registry provides both names from one owner.
      if (key === "delegates") continue;
      await this.runtime.mount(`registry/${key}`, REGISTRY_SERVICES[key]);
    }
    await this.runtime.mount("provenance", {
      name: "provenance",
      apply: (ctx: Context): void => {
        new ProvenanceService(ctx, (row) => {
          const record = this.records.get(row);
          const info = record?.via === PluginVia.Reloader ? this.reloader.infoOf(row) : undefined;
          const module = record?.row.module;
          return { ...(module === undefined ? {} : { module }), ...(info === undefined ? {} : { bundle: info.hash, swaps: info.swaps }) };
        });
      },
    });
    const kernel = this;
    await this.runtime.mount("pluginLifecycle", {
      name: "pluginLifecycle",
      apply: (ctx: Context): void => {
        const svc = new (class extends Service implements IPluginLifecycleService {
          constructor(c: Context) {
            super(c, "pluginLifecycle");
          }
          retain = (pluginId: string): (() => void) => kernel.retainRun(pluginId);
          activeRuns = (pluginId: string): number => kernel.activeRuns(pluginId);
          onDrain = (pluginId: string, listener: (draining: boolean) => void): (() => void) => kernel.onDrain(pluginId, listener);
        })(ctx);
        void svc;
      },
    });
    await this.runtime.mount("agentExtensions", {
      name: "agentExtensions",
      apply: (ctx: Context): void => {
        const entries = new Map<string, IAgentExtension>();
        const svc = new (class extends Service implements IAgentExtensionsService {
          constructor(c: Context) {
            super(c, "agentExtensions");
          }
          register = (id: string, extension: IAgentExtension, ownerCtx: Context): (() => void) => {
            entries.set(id, extension);
            const remove = (): void => {
              if (entries.get(id) === extension) {
                entries.delete(id);
              }
            };
            ownerCtx.effect(() => remove);
            return remove;
          };
          forAgent = (agentId: string): readonly IAgentExtension[] => {
            const matched: IAgentExtension[] = [];
            for (const ext of entries.values()) {
              if (ext.agents.includes(agentId)) {
                matched.push(ext);
              }
            }
            return matched;
          };
        })(ctx);
        void svc;
      },
    });
  }

  async mount(input: IPluginRowInput): Promise<void> {
    this.assertRunning("mount");
    const [row] = parsePluginsConfig({ plugins: [input] }).plugins;
    if (row === undefined) {
      return Promise.resolve();
    }
    return this.lanes.run(row.id, async () => {
      this.assertRunning(`mount of "${row.id}"`);
      if (this.records.has(row.id)) {
        throw new Error(`plugin "${row.id}" is already mounted; use replace("${row.id}") or unmount it first`);
      }
      await this.start(row);
    });
  }

  async unmount(id: string): Promise<void> {
    this.assertRunning("unmount");
    return this.lanes.run(id, () => {
      this.assertRunning(`unmount of "${id}"`);
      return this.unmountNow(id);
    });
  }

  safeMode(): boolean {
    return this.safe;
  }

  registerKillStage(stage: KillStage, handler: IKillHandler): () => void {
    const set = this.killHandlers.get(stage) ?? new Set<IKillHandler>();
    set.add(handler);
    this.killHandlers.set(stage, set);
    return () => {
      set.delete(handler);
    };
  }

  globalKill(): boolean {
    return this.killed;
  }

  async setGlobalKill(on: boolean): Promise<void> {
    const was = this.killed;
    this.killed = on;
    if (!on || was) {
      return;
    }
    for (const [id] of this.records) {
      if (this.trustOf(id) !== PluginTrust.Bundled) {
        await this.runKillStage(KillStage.Hooks, id);
      }
    }
  }

  private async runKillStage(stage: KillStage, id: string): Promise<string | undefined> {
    let failure: string | undefined;
    for (const handler of [...(this.killHandlers.get(stage) ?? [])]) {
      try {
        await handler(id);
      } catch (error) {
        failure ??= message(error);
      }
    }
    return failure;
  }

  async kill(id: string): Promise<IKillReport> {
    this.assertRunning("kill");
    return this.lanes.run(id, async () => {
      this.assertRunning(`kill of "${id}"`);
      if (!this.records.has(id)) {
        throw new Error(`plugin "${id}" is not mounted`);
      }
      const stages: { stage: KillStage; error?: string }[] = [];
      const withHandlers = [...this.killHandlers].filter(([, set]) => set.size > 0).map(([stage]) => stage);
      for (const stage of killPlan(withHandlers)) {
        const error = await this.runKillStage(stage, id);
        stages.push(error === undefined ? { stage } : { stage, error });
      }
      await this.replaceNow(id, { enabled: false }, { force: true });
      return { id, stages };
    });
  }

  private async unmountNow(id: string): Promise<void> {
    if (!this.records.has(id)) {
      throw new Error(`plugin "${id}" is not mounted`);
    }
    await this.stop(id);
    this.records.delete(id);
    this.declared.delete(id);
    this.hashes.delete(id);
  }

  async replace(id: string, patch: Partial<Omit<IPluginRowInput, "id">> = {}): Promise<void> {
    this.assertRunning("replace");
    return this.lanes.run(id, () => {
      this.assertRunning(`replace of "${id}"`);
      return this.replaceNow(id, patch);
    });
  }

  retainRun(id: string): () => void {
    this.runCounts.set(id, (this.runCounts.get(id) ?? 0) + 1);
    let released = false;
    return () => {
      if (released) {
        return;
      }
      released = true;
      const next = (this.runCounts.get(id) ?? 1) - 1;
      if (next <= 0) {
        this.runCounts.delete(id);
        if (this.phase === KernelPhase.Running && this.records.get(id)?.phase === PluginPhase.Draining) {
          void this.lanes
            .run(id, async () => {
              if (this.phase !== KernelPhase.Running) {
                return;
              }
              const rec = this.records.get(id);
              if (rec?.phase === PluginPhase.Draining && this.activeRuns(id) === 0) {
                await this.stop(id);
                await this.start(rec.row);
              }
            })
            .catch(() => undefined);
        }
      } else {
        this.runCounts.set(id, next);
      }
    };
  }

  activeRuns(id: string): number {
    return this.runCounts.get(id) ?? 0;
  }

  onDrain(id: string, listener: (draining: boolean) => void): () => void {
    let set = this.drainListeners.get(id);
    if (set === undefined) {
      set = new Set();
      this.drainListeners.set(id, set);
    }
    set.add(listener);
    return () => {
      set?.delete(listener);
      if (set !== undefined && set.size === 0) {
        this.drainListeners.delete(id);
      }
    };
  }

  private notifyDrain(id: string, draining: boolean): void {
    const listeners = this.drainListeners.get(id);
    if (listeners === undefined) {
      return;
    }
    for (const listener of [...listeners]) {
      try {
        listener(draining);
      } catch {
      }
    }
  }

  private async replaceNow(id: string, patch: Partial<Omit<IPluginRowInput, "id">> = {}, options: { readonly force?: boolean } = {}): Promise<void> {
    const record = this.records.get(id);
    const current = record?.row;
    if (record === undefined || current === undefined) {
      throw new Error(`plugin "${id}" is not mounted`);
    }
    const [next] = parsePluginsConfig({ plugins: [{ ...current, ...patch, id }] }).plugins;
    const target = next!;
    if (options.force !== true && record.phase === PluginPhase.Mounted && target.enabled === false && this.activeRuns(id) > 0) {
      this.advance(id, { kind: PluginEventKind.DrainStarted, row: target });
      this.notifyDrain(id, true);
      return;
    }
    if (options.force !== true && record.phase === PluginPhase.Draining && target.enabled === true) {
      this.advance(id, { kind: PluginEventKind.DrainCancelled, row: target });
      this.notifyDrain(id, false);
      return;
    }
    await this.stop(id);
    await this.start(target);
  }

  async sync(input: readonly IPluginRowInput[]): Promise<void> {
    this.assertRunning("sync");
    const wanted = parsePluginsConfig({ plugins: input }).plugins;
    const ids = new Set(wanted.map((row) => row.id));
    return this.lanes.run(SYNC_LANE, async () => {
      for (const id of [...this.records.keys()]) {
        if (!ids.has(id)) {
          await this.lanes.run(id, async () => {
            this.assertRunning(`unmount of "${id}"`);
            if (this.records.has(id)) {
              await this.unmountNow(id);
            }
          });
        }
      }
      for (const row of wanted) {
        await this.lanes.run(row.id, () => {
          this.assertRunning(`sync of "${row.id}"`);
          return this.syncRow(row);
        });
      }
    });
  }

  private async syncRow(row: IPluginRow): Promise<void> {
    const record = this.records.get(row.id);
    if (record === undefined) {
      await this.start(row);
    } else if (record.row.module !== row.module || record.phase === PluginPhase.Failed || record.phase === PluginPhase.Lost) {
      await this.replaceNow(row.id, row);
    } else if (!sameJson(record.row.options, row.options) || record.row.enabled !== row.enabled) {
      if (record.via === PluginVia.Reloader || this.isFileRow(row.module)) {
        await this.replaceNow(row.id, row);
        return;
      }
      await this.loader.update(row.id, { config: row.options, disabled: !row.enabled });
      await this.settle(row.id);
      this.advance(row.id, { kind: PluginEventKind.Updated, row });
    }
  }

  pluginRows(): readonly IPluginRow[] {
    return [...this.records.values()].map((record) => record.row);
  }

  snapshot(): IKernelSnapshot {
    const services: Record<string, string> = {};
    for (const key of [...REGISTRY_KEYS]) {
      services[key] = "kernel";
    }
    services["provenance"] = "kernel";
    const plugins: IPluginSnapshot[] = [...this.records.values()].map((record) => {
      const { row } = record;
      const bundled = record.via === PluginVia.Reloader;
      const fiber = bundled ? this.reloader.fiberOf(row.id) : this.entryOf(row.id)?.fiber;
      const info = bundled ? this.reloader.infoOf(row.id) : undefined;
      const last = this.lastReload.get(row.id);
      const provides = fiber === undefined ? [] : [...fiber.provisions].map((impl) => impl.name);
      for (const key of provides) {
        services[key] = row.id;
      }
      const fiberFailure = this.fiberError(fiber);
      const status = pluginStatus(record, fiber?.state, fiberFailure !== undefined);
      const failure = record.phase === PluginPhase.Failed || record.phase === PluginPhase.Lost ? record.error : record.phase === PluginPhase.Mounted ? fiberFailure : undefined;
      return {
        id: row.id,
        module: row.module,
        enabled: row.enabled,
        status,
        ...(failure === undefined ? {} : { error: failure }),
        provides,
        via: record.via,
        capabilities: declaredWires(this.declared.get(row.id) ?? {}),
        trust: this.trustOf(row.id),
        ...(info === undefined ? {} : { swaps: info.swaps, bundle: info.hash }),
        ...(last === undefined || !bundled
          ? {}
          : { lastReload: { status: last.status, ...(last.error === undefined ? {} : { error: last.error }), ...(last.stage === undefined ? {} : { stage: last.stage }) } }),
      };
    });
    const registries = Object.fromEntries(
      REGISTRY_KEYS.map((key) => [
        key,
        (this.root.get(key)?.list() ?? []).map((row) => ({ id: row.id, ...(row.owner === undefined ? {} : { owner: row.owner }) })),
      ]),
    ) as unknown as IKernelSnapshot["registries"];
    return {
      plugins,
      services,
      registries,
      reload: {
        swaps: this.reloader.swaps,
        sweeps: this.sweepCount,
        bundles: this.bundleCount(),
        needsRecycle: this.reloader.needsRecycle,
        ...(this.reloader.recycleAdvice === undefined ? {} : { recycleAdvice: this.reloader.recycleAdvice }),
        watching: this.watchPhase === WatchPhase.Watching,
        ...(this.lastSweep === undefined ? {} : { lastSweep: this.lastSweep }),
      },
      ...(this.configError === undefined ? {} : { configError: this.configError }),
    };
  }

  private bundleCount(): number {
    try {
      return readdirSync(this.reloadConfig.cacheDir ?? this.ownCache!).filter((name) => name.endsWith(".cjs")).length;
    } catch {
      return 0;
    }
  }

  dispose(): Promise<void> {
    this.disposal ??= this.disposeNow();
    return this.disposal;
  }

  private async disposeNow(): Promise<void> {
    this.phase = kernelStep(this.phase, KernelEventKind.Dispose);
    this.stopWatching(WatchEventKind.Stop);
    await this.lanes.idle();
    await this.configQueue.catch(() => undefined);
    await Promise.all([...this.sweeping]);
    const errors: unknown[] = [];
    const clean = async (work: () => unknown): Promise<void> => {
      try { await work(); } catch (error) { errors.push(error); }
    };
    // Loader rows must drain before their registries and loader are unmounted.
    await Promise.all([...this.records.keys()].map((id) => clean(() => this.stop(id))));
    await clean(() => this.reloader.dispose());
    await clean(() => this.runtime.dispose());
    await clean(this.releaseGate);
    await clean(() => this.releaseModules?.());
    this.records.clear();
    if (this.ownCache !== undefined) {
      await clean(() => rmSync(this.ownCache!, { recursive: true, force: true }));
    }
    this.phase = kernelStep(this.phase, KernelEventKind.Disposed);
    if (errors.length) throw new AggregateError(errors, "Kernel cleanup failed");
  }

  private async start(row: IPluginRow): Promise<void> {
    this.lastReload.delete(row.id);
    if (row.enabled && this.trustOf(row.id, row.module, row.source) !== PluginTrust.Bundled) {
      if (this.killed) {
        this.records.set(row.id, pluginFailedAtStart(row, PluginVia.Loader, `global kill: ${capabilityDenied(row.id, KILLED_CAPABILITY).message}`));
        this.caps.onCapabilityDenied?.(row.id, KILLED_CAPABILITY);
        throw capabilityDenied(row.id, KILLED_CAPABILITY);
      }
      if (this.safe) {
        this.records.set(row.id, pluginFailedAtStart(row, PluginVia.Loader, SAFE_MODE_REASON));
        return;
      }
    }
    let file: string | undefined;
    try {
      file = row.enabled ? this.fileOf(row.module) : undefined;
    } catch (error) {
      this.records.set(row.id, pluginFailedAtStart(row, PluginVia.Loader, message(error)));
      return;
    }
    this.records.set(row.id, pluginStart(row, file === undefined ? PluginVia.Loader : PluginVia.Reloader));
    if (file !== undefined) {
      const added = await this.reloader.add({ id: row.id, entry: file, config: row.options });
      if (added.status === "applied") {
        this.noteHash(row.id, this.reloader.infoOf(row.id)?.hash);
      }
      this.advance(row.id, added.status === "applied" ? { kind: PluginEventKind.Mounted } : { kind: PluginEventKind.MountFailed, error: added.error ?? "the plugin failed to mount" });
      return;
    }
    if (row.enabled) {
      try {
        const module: unknown = await this.loader.import(this.loaderName(row.module));
        if (module === undefined) {
          throw new Error(`no module "${row.module}"`);
        }
        this.declare(row.id, module);
      } catch (error) {
        this.advance(row.id, { kind: PluginEventKind.MountFailed, error: message(error) });
        return;
      }
    }
    const options = { id: row.id, name: this.loaderName(row.module), config: row.options, disabled: !row.enabled };
    try {
      await this.loader.create(options);
      await this.settle(row.id);
    } catch (error) {
      this.advance(row.id, { kind: PluginEventKind.MountFailed, error: message(error) });
      throw error;
    }
    if (row.enabled) {
      this.advance(row.id, { kind: PluginEventKind.Mounted });
    }
  }

  private loaderName(module: string): string {
    const given = this.modules[module];
    if (given === undefined) {
      return module;
    }
    this.loader.builtins[module] = given;
    return `cordis:${module}`;
  }

  private async stop(id: string): Promise<void> {
    const record = this.records.get(id);
    if (record === undefined) {
      return;
    }
    this.advance(id, { kind: PluginEventKind.Unmount });
    if (record.via === PluginVia.Reloader) {
      await this.reloader.remove(id);
      return;
    }
    const entry = this.entryOf(id);
    if (entry === undefined) {
      return;
    }
    const fiber = entry.fiber;
    this.loader.remove(id);
    await fiber?.dispose();
  }

  private async settle(id: string): Promise<void> {
    const fiber = this.entryOf(id)?.fiber;
    if (fiber !== undefined && fiberStatus(fiber.state) === PluginStatus.Loading) {
      await fiber.await().catch(() => undefined);
    }
  }

  private entryOf(id: string): Entry | undefined {
    try {
      return this.loader.resolve(id);
    } catch {
      return undefined;
    }
  }

  private fiberError(fiber: Fiber | undefined): string | undefined {
    const error = (fiber as unknown as { _error?: unknown } | undefined)?._error;
    return error === undefined ? undefined : message(error);
  }
}

export { modulesOf } from "./Live";

export async function bootHarness(config: IBootConfig): Promise<IKernel> {
  // Validate before allocating effects, including when a host lends its runtime.
  const rows = parsePluginsConfig({ plugins: config.plugins }).plugins;
  const hostReleases = normalizeHostReleases(config.hostReleases);
  const runtime = new KernelRuntime(config.runtime);
  const root = runtime.context;
  let kernel: Kernel | undefined;
  try {
    // Never replace a service owned by the lending host.
    for (const key of ["loader", ...REGISTRY_KEYS, "provenance", "pluginLifecycle", "agentExtensions"]) {
      if (root.get(key) !== undefined) throw new Error(`Cordis service already owned: ${key}`);
    }
    const baseUrl = config.baseUrl ?? pathToFileURL(`${process.cwd()}/`).href;
    await runtime.mount("loader", Loader, { baseUrl });
    const loader = root.loader;
    for (const [name, plugin] of Object.entries(config.builtins ?? {})) {
      loader.builtins[name] = plugin;
    }
    kernel = new Kernel(root, loader, runtime, baseUrl, config.reload ?? {}, config.modules, {
      ...(config.grants === undefined ? {} : { grants: config.grants }),
      ...(config.onCapabilityDenied === undefined ? {} : { onCapabilityDenied: config.onCapabilityDenied }),
    }, config.allow, config.safeMode ?? safeModeFromEnv(), hostReleases);
    kernel.bindModules(config.modules ?? {});
    await kernel.mountRegistries();
    for (const row of rows) await kernel.mount(row);
    return kernel;
  } catch (error) {
    // A borrowed root remains usable by its owner after partial startup drains.
    try {
      await (kernel === undefined ? runtime.dispose() : kernel.dispose());
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], "Kernel boot and cleanup failed", { cause: error });
    }
    throw error;
  }
}
