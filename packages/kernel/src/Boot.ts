import { Context, Service } from "@deepseek-ai/cordis";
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
import type { SweepReport } from "./reload/Sweep";
import { REGISTRY_KEYS, REGISTRY_SERVICES } from "./Services";
import type { IAgentExtension, IAgentExtensionsService, IPluginLifecycleService, RegistryKey } from "./Services";
import { setWatching } from "./Watch";

/** A plugin row names a path its package does not export: the package and the export, so the fix is one line in its package.json. */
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

/** The package a bare specifier names, when it is installed (a package.json in a node_modules above `baseDir`) and the path inside it. */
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

/** How file-path rows are reloaded (the bundle swap, `docs/RELOAD.md`). Every field is optional. */
export interface IReloadConfig {
  /** Where bundles are written. Default: a folder of its own under the system temp folder, removed on dispose. */
  readonly cacheDir?: string;
  /** Packages kept out of the bundles (shared instances), besides Cordis and the kernel. */
  readonly external?: readonly string[];
  /**
   * Folders of host code that plugins share rather than bundle (their imports stay `require`s of the host's own modules, so
   * classes and state have one identity). Default: `src` under the base URL's folder. `[]` bundles everything.
   */
  readonly shared?: readonly string[];
  /** Quiet time after the last file event before a rebuild. Default 50 ms. */
  readonly debounceMs?: number;
  /** Sweep (delete stale bundles, collect garbage) after this many swaps since the last sweep. Default 25; 0 turns it off. */
  readonly sweepEvery?: number;
  /** Advise a recycle after this many swaps. Default 500. */
  readonly maxSwapsBeforeRecycle?: number;
  /** Advise a recycle when RSS after a sweep is this far over the start. Default: no bound. */
  readonly maxRssGrowthMb?: number;
  /** Told of every reload result (applied, unchanged, rolled-back, failed). */
  readonly onResult?: (result: ReloadResult) => void;
  readonly onRecycle?: (reason: string) => void;
}

export interface IBootConfig {
  /** The rows to mount, in order. Order does not matter for correctness: `inject` makes a plugin wait for its services. */
  readonly plugins: readonly IPluginRowInput[];
  /** Base URL for relative module specifiers. Default: the working directory. */
  readonly baseUrl?: string;
  /**
   * In-memory plugins, addressed as `cordis:<name>` in a row's `module`. For tests and embedding; a deployment names
   * real modules.
   */
  readonly builtins?: Readonly<Record<string, unknown>>;
  /**
   * Modules the program already holds, by the specifier a row's `module` (or a storage driver package) names. A row whose module is
   * here mounts this module and is never resolved or imported: for a bundled program (`bun build --compile`), where an import by
   * name cannot be found at run time (docs/COMPILED_BUILD.md). Rows not named here load as usual.
   */
  readonly modules?: Readonly<Record<string, object>>;
  readonly reload?: IReloadConfig;
  /** Where grants are read (the host gives one backed by storage). Absent: only bundled plugins keep their power (default closed). */
  readonly grants?: IGrantSource;
  /** Told of each refused use of a capability (the host turns it into an audit event). */
  readonly onCapabilityDenied?: (plugin: string, capability: PluginCapabilityName) => void;
  /** The operator allow list of the plugins file (`allow`): a ceiling and a pre-approval per plugin id. A watched plugins file replaces it. */
  readonly allow?: Readonly<Record<string, readonly string[]>>;
  /** Safe mode: only rows whose trust is `bundled` mount. Absent: the environment decides (`AGENT_HARNESS_SAFE_MODE=1`). */
  readonly safeMode?: boolean;
}

export interface IWatchOptions {
  /** A plugins file to follow: when it changes it is read and `sync`ed. A file that is invalid is reported (`configError`), not applied. */
  readonly config?: string;
  readonly debounceMs?: number;
  /** Told after each sync of the watched file: `error` is set when it could not be read or applied. */
  readonly onConfigSync?: (outcome: { readonly error?: string }) => void;
}

export { PluginStatus } from "./Phases";

export interface IPluginSnapshot {
  readonly id: string;
  readonly module: string;
  readonly enabled: boolean;
  /** `pending` means waiting for a service it injects. */
  readonly status: PluginStatus;
  readonly error?: string;
  /** Service keys this plugin provides. */
  readonly provides: readonly string[];
  /** `reloader` for a row mounted from a file (bundle swap, source edits take effect); `loader` for `cordis:<name>` and package rows. */
  readonly via: PluginVia;
  /** The capabilities the plugin declares, as wire strings (its `capabilities` field and its `data` declaration). */
  readonly capabilities: readonly string[];
  /** The trust tier, derived from the source; a plugin never sets it. */
  readonly trust: PluginTrust;
  /** Successful swaps of this plugin's code since it was mounted (reloader rows). */
  readonly swaps?: number;
  /** Hash of the bundle it runs from (reloader rows): changes with every source change. */
  readonly bundle?: string;
  /** The last reload: `rolled-back` means a bad edit was refused and the previous version still serves. */
  readonly lastReload?: { readonly status: ReloadResult["status"]; readonly error?: string; readonly stage?: ReloadResult["stage"] };
}

export interface IReloadSnapshot {
  /** Successful swaps across all plugins. */
  readonly swaps: number;
  readonly sweeps: number;
  /** Bundle files in the cache folder now (after a sweep: one per reloader row). */
  readonly bundles: number;
  readonly needsRecycle: boolean;
  /** Why a recycle (a new process) is advised. */
  readonly recycleAdvice?: string;
  readonly watching: boolean;
  readonly lastSweep?: SweepReport;
}

export interface IKernelSnapshot {
  readonly plugins: readonly IPluginSnapshot[];
  /** Service key to who provides it: a plugin id, or `kernel` for the registries. */
  readonly services: Readonly<Record<string, string>>;
  readonly registries: Readonly<Record<RegistryKey, readonly { readonly id: string; readonly owner?: string }[]>>;
  readonly reload: IReloadSnapshot;
  /** The last problem reading or applying the watched plugins file; cleared by the next good sync. */
  readonly configError?: string;
}

export interface IKernel {
  /** The root Cordis context: `root.tools`, `root.on("registry/changed", ...)`. */
  readonly root: Context;
  /** Add a row and mount it (unless `enabled: false`). A row that fails to load is recorded as failed; others are unaffected. */
  mount(row: IPluginRowInput): Promise<void>;
  /** Dispose the plugin and drop its row. Everything it registered is removed. */
  unmount(id: string): Promise<void>;
  /** Re-import and remount a row, optionally with a patch (another module, other options). Dependents re-apply. */
  replace(id: string, patch?: Partial<Omit<IPluginRowInput, "id">>): Promise<void>;
  /** Make the mounted set equal to `rows`: create the new ones, remove the missing ones, update the changed ones. */
  sync(rows: readonly IPluginRowInput[]): Promise<void>;
  /**
   * Rebuild a plugin from its source and swap it in now. A row mounted from a file is bundled again (a bad edit is rolled
   * back and reported); another row is remounted (`replace`).
   */
  reload(id: string): Promise<ReloadResult>;
  /** Start following source files of mounted file rows (and, with `config`, the plugins file), and data the plugins watch. */
  watch(options?: IWatchOptions): void;
  unwatch(): void;
  /** Delete stale bundles and collect garbage; also done automatically every `sweepEvery` swaps. */
  sweep(): Promise<SweepReport>;
  snapshot(): IKernelSnapshot;
  /** The guard options of one plugin owner (its live effective set and the denial callback): the host builds `scopeLookups` with them. */
  lookupGuard(owner: string): IGuardOptions;
  /** The plugin rows as given, options included (the snapshot leaves them out). For a reader that must not print them: `doctor` lists the secret references in them. */
  pluginRows(): readonly IPluginRow[];
  /** True when only bundled plugins mount. Fixed at boot. */
  safeMode(): boolean;
  /** Plug a registry into the kill order: `handler(pluginId)` drops what that plugin put there. Returns the dispose function. */
  registerKillStage(stage: KillStage, handler: IKillHandler): () => void;
  /**
   * Kill one plugin: its handlers run stage by stage in `KILL_ORDER` (a throwing one is recorded and the later stages still run),
   * then the row is disabled and its registrations are stopped. A missing id throws.
   */
  kill(id: string): Promise<IKillReport>;
  /** The global kill flag. While on, a non-bundled plugin cannot register or mount; turning it on stops their hooks once. Turning it off restarts nothing. */
  setGlobalKill(on: boolean): Promise<void>;
  globalKill(): boolean;
  /** Retain an active run against a plugin so disabling defers disposal (`Draining`) until all retained runs release. */
  retainRun(id: string): () => void;
  /** Number of currently active retained runs for a plugin. */
  activeRuns(id: string): number;
  /** Subscribe to drain transitions (`true` when entering `Draining`, `false` when re-enabled before drain completes). */
  onDrain(id: string, listener: (draining: boolean) => void): () => void;
  /** Dispose every plugin and the registries. */
  dispose(): Promise<void>;
}

/** The lane of a whole-set operation (`sync`): it takes the per-id lanes one at a time inside it. */
const SYNC_LANE = "\0sync";

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function sameJson(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

/** Mark the config row a bundled plugin belongs to, so registries can name the owner of what it registers. */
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
  /** One record per plugin row: its row, how it is mounted and its phase. The only store of a plugin's state. */
  private readonly records = new Map<string, PluginRecord>();

  private readonly lastReload = new Map<string, ReloadResult>();

  /** One operation at a time per plugin id (mount, unmount, replace, sync's steps, reload, watched swaps). */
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

  /** Sweeps started by a reload result, so dispose waits for them instead of removing the cache under them. */
  private readonly sweeping = new Set<Promise<unknown>>();

  /** Following files: one phase for the kernel; the config file's watcher and timer belong to it. */
  private watchPhase: WatchPhase = WatchPhase.Idle;

  private configError: string | undefined;

  private configWatcher: FSWatcher | undefined;

  private configTimer: ReturnType<typeof setTimeout> | undefined;

  private configQueue: Promise<unknown> = Promise.resolve();

  private readonly kernelFibers: Fiber[] = [];

  /** Active run counts per plugin id for deferred disposal (`Draining`). */
  private readonly runCounts = new Map<string, number>();

  /** Drain transition listeners per plugin id (`true` = DrainStarted, `false` = DrainCancelled). */
  private readonly drainListeners = new Map<string, Set<(draining: boolean) => void>>();

  /** What each mounted plugin declares (its `capabilities` and `data`), read from the module it was applied from. */
  private readonly declared = new Map<string, IDeclaring>();

  /** The bundle hash each plugin last ran from, to tell a code change (a new hash) from a repeat. */
  private readonly hashes = new Map<string, string>();

  /** The operator allow list, plugin id to capability names. */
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

  /**
   * The trust tier of a plugin, in order: the grant source when it knows, the row's `source` (marketplace, agent; set by the host),
   * else from the row's module (a program module is bundled, a path is user). Unknown: `user` (closed).
   */
  private trustOf(id: string, rowModule?: string, rowSource?: RowSource): PluginTrust {
    const fromHost = this.caps.grants?.trust?.(id);
    if (fromHost !== undefined) {
      return fromHost;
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

  /** Remember the bundle hash a plugin runs from; a new hash tells the grant source once (`code_changed`). The first hash is not a change. */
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
    baseUrl: string,
    private readonly reloadConfig: IReloadConfig,
    private readonly modules: Readonly<Record<string, object>> = {},
    private readonly caps: Pick<IBootConfig, "grants" | "onCapabilityDenied"> = {},
    allow: Readonly<Record<string, readonly string[]>> = {},
    safeMode: boolean = safeModeFromEnv(),
  ) {
    this.safe = safeMode;
    this.setAllow(allow);
    setRegisterGate(root, (registry, owner, entry) => {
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
    this.baseDir = fileURLToPath(baseUrl);
    this.ownCache =
      reloadConfig.cacheDir === undefined ? join(tmpdir(), `plugin-bundles-${process.pid}-${Math.random().toString(36).slice(2, 8)}`) : undefined;
    this.reloader = new Reloader(root, {
      cacheDir: reloadConfig.cacheDir ?? this.ownCache!,
      ...(reloadConfig.external === undefined ? {} : { external: reloadConfig.external }),
      shared: reloadConfig.shared ?? [join(this.baseDir, "src")],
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
  }

  /**
   * The source file of a row whose module is a path or a workspace package specifier (not `cordis:<name>`), when it exists.
   * A package specifier (`@agent-harness/plugin-tools/Builtin`) is resolved by Bun from the base directory; when it lands on a
   * TypeScript file outside `node_modules` (a workspace package, whose `exports` point at source) the row is a file row:
   * bundled and hot reloaded. An installed package (JavaScript, or under `node_modules`) stays a loader import.
   */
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
    return undefined;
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
      // An installed package that does not export this path must not fall through to the loader, which would import it without
      // the reloader (no hot reload, and not the entry the package meant to give): the row fails, naming the package and the export.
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

  /** Move a plugin's record by one event. A plugin no longer in the kernel (unmounted meanwhile) has nothing to move. */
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

  /** Mount the registry services as plugins of the root context. */
  async mountRegistries(): Promise<void> {
    for (const key of REGISTRY_KEYS) {
      const fiber = this.root.plugin(REGISTRY_SERVICES[key]);
      await fiber;
      this.kernelFibers.push(fiber);
    }
    const provenance = this.root.plugin({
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
    await provenance;
    this.kernelFibers.push(provenance);
    const kernel = this;
    const lifecycle = this.root.plugin({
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
    await lifecycle;
    this.kernelFibers.push(lifecycle);
    const agentExtensions = this.root.plugin({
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
    await agentExtensions;
    this.kernelFibers.push(agentExtensions);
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

  /** Run the handlers of one stage for a plugin; the error of the first one that throws is returned, the others still run. */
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
      // last: the row is disabled and the plugin's own registrations go with its stop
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
        // a failing listener never blocks drain transition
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

  /**
   * Refuse new operations, let the ones in flight end (the ones queued behind them refuse), then dispose every plugin and the
   * registries. Calling it again returns the same disposal.
   */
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
    await this.reloader.dispose();
    await this.root.fiber.dispose();
    this.records.clear();
    if (this.ownCache !== undefined) {
      rmSync(this.ownCache, { recursive: true, force: true });
    }
    this.phase = kernelStep(this.phase, KernelEventKind.Disposed);
  }

  /** Import first (so a bad module is a recorded failure, not a silent log line), then create the loader entry. Runs in the row's lane. */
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
    // the loader takes the id from the options object (its type omits it)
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

  /** The name the loader imports a row's module by: a module the program gave is a builtin (`cordis:`), anything else is the specifier. */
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

  /** Wait while a plugin is applying. A plugin waiting for a service (`pending`) does not block: it applies when one appears. */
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

/**
 * Build the root context, mount the registry services, then mount the plugins the config names. A plugin that fails to
 * import or apply is reported in the snapshot as `failed`; it does not stop the others.
 */
const rootModules = new WeakMap<Context, Readonly<Record<string, object>>>();

/** The `modules` the harness was booted with (empty when none): a plugin that imports by name asks here first (the `storage` plugin does). */
export function modulesOf(ctx: Context): Readonly<Record<string, object>> {
  return rootModules.get(ctx.root) ?? {};
}

export async function bootHarness(config: IBootConfig): Promise<IKernel> {
  const root = new Context();
  const baseUrl = config.baseUrl ?? pathToFileURL(`${process.cwd()}/`).href;
  await root.plugin(Loader, { baseUrl });
  const loader = root.loader;
  for (const [name, plugin] of Object.entries(config.builtins ?? {})) {
    loader.builtins[name] = plugin;
  }
  const kernel = new Kernel(root, loader, baseUrl, config.reload ?? {}, config.modules, {
    ...(config.grants === undefined ? {} : { grants: config.grants }),
    ...(config.onCapabilityDenied === undefined ? {} : { onCapabilityDenied: config.onCapabilityDenied }),
  }, config.allow, config.safeMode ?? safeModeFromEnv());
  rootModules.set(root, config.modules ?? {});
  await kernel.mountRegistries();
  const rows = parsePluginsConfig({ plugins: config.plugins }).plugins;
  for (const row of rows) {
    await kernel.mount(row);
  }
  return kernel;
}

