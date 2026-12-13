import type { Context, Fiber } from "@deepseek-ai/cordis";
import { type FSWatcher, existsSync, watch } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { type Built, buildPlugin, describe } from "./Bundle";
import { KernelDisposedError, WatchEventKind, WatchPhase, watchStep } from "../Phases";
import { type SweepReport, sweepCache } from "./Sweep";

/** A plugin the reloader owns: where its source is, and the config it is mounted with. */
export type PluginSpec = { readonly id: string; readonly entry: string; readonly config?: unknown };

export type ReloadStatus =
  /** the new code is mounted and the old one is disposed */
  | "applied"
  /** the rebuilt bundle is byte-identical to the mounted one: nothing was touched */
  | "unchanged"
  /** the new code failed to build, load or mount; the previous code is mounted (it never left, or was put back) */
  | "rolled-back"
  /** the first mount failed: there is nothing to keep, the plugin is not registered */
  | "failed";

export type ReloadResult = {
  readonly id: string;
  readonly status: ReloadStatus;
  /** the hash of the bundle this result is about (the new one, or the one still mounted for a rollback) */
  readonly hash?: string;
  readonly error?: string;
  /** the stage that failed: building, loading (evaluating) or mounting (`apply`) */
  readonly stage?: "build" | "load" | "mount";
  readonly ms: number;
  readonly swaps: number;
};

export type ReloaderOptions = {
  /** Where bundles are written. Bare imports resolve from the plugin's own folder, not from here. */
  readonly cacheDir: string;
  /** Bare specifiers kept external, added to Cordis and the kernel. List every package whose class identity must be shared. */
  readonly external?: readonly string[];
  /** Folders of host code plugins share instead of bundling (see `BundleOptions.shared`). */
  readonly shared?: readonly string[];
  /** Quiet time after the last file event before a rebuild. Default 50 ms. */
  readonly debounceMs?: number;
  /** After this many successful swaps in one process `needsRecycle` turns true and `onRecycle` is called. Default 500. */
  readonly maxSwapsBeforeRecycle?: number;
  /** Also advise a recycle when RSS after `sweep` is this many MB past the figure at construction. Default: no bound. */
  readonly maxRssGrowthMb?: number;
  readonly onRecycle?: (reason: string) => void;
  /**
   * Called with each plugin the build produced, before it is mounted; the returned handle is what is mounted. The kernel
   * uses it to tell the registries which config row a plugin belongs to.
   */
  readonly decorate?: (id: string, handle: PluginHandle) => PluginHandle;
  readonly onResult?: (result: ReloadResult) => void;
  /** Told when a swap of a mounted plugin begins and how it ends (the kernel keeps the plugin's phase from it). */
  readonly onSwap?: (id: string, swap: SwapEvent) => void;
  /**
   * Runs the reload a file event asks for (`watch`): the kernel passes its one-at-a-time-per-id queue so a watched edit cannot
   * run between the two halves of its own `replace`. Default: run at once. Direct calls (`reload`, `add`, `remove`) are not wrapped.
   */
  readonly lane?: <T>(id: string, work: () => Promise<T>) => Promise<T>;
};

export const SwapEventKind = {
  /** a swap of a mounted plugin began */
  Started: "started",
  /** it ended with a plugin mounted: the new code, or the old code (never left, or put back) */
  Settled: "settled",
  /** it ended with nothing mounted: the old code could not be put back */
  Lost: "lost",
} as const;
export type SwapEventKind = (typeof SwapEventKind)[keyof typeof SwapEventKind];
export type SwapEvent = { readonly kind: typeof SwapEventKind.Started | typeof SwapEventKind.Settled } | { readonly kind: typeof SwapEventKind.Lost; readonly error: string };

export type PluginHandle = { readonly apply: (...args: never[]) => unknown; readonly name?: string };

type Mounted = { readonly spec: PluginSpec; built: Built; handle: PluginHandle; swaps: number };

/** What the reloader knows of a mounted plugin. */
export type PluginInfo = { readonly hash: string; readonly file: string; readonly swaps: number };

// `@agent-harness/*` covers every workspace package, the `plugin-*` packages included: a plugin `require`s the host's instance of them (class identity)
const DEFAULT_EXTERNAL = ["@deepseek-ai/cordis", "@agent-harness/*", "@harness/kernel", "zod"];

/** Pick the plugin out of a bundle's exports: the module itself (`export function apply`), or its `default`. */
function pluginOf(exports: Record<string, unknown>): PluginHandle {
  const candidate = typeof exports["apply"] === "function" ? exports : exports["default"];
  if (typeof candidate === "function") {
    return candidate as unknown as PluginHandle;
  }
  if (typeof candidate === "object" && candidate !== null && typeof (candidate as PluginHandle).apply === "function") {
    return candidate as PluginHandle;
  }
  throw new Error("load failed: the plugin exports neither `apply` nor a `default` plugin");
}

function failure(error: unknown): { error: string; stage: "build" | "load" } {
  const message = describe(error);
  return { error: message, stage: message.startsWith("build failed") ? "build" : "load" };
}

/**
 * Rebuilds and swaps plugins on a running Cordis context.
 *
 * A reload is: bundle the changed source (kernel and shared packages external) to a content-hashed file, evaluate it off to
 * the side (a build or load error ends the reload with the old plugin untouched), then dispose the old plugin and mount the
 * new one; if the mount fails the old code is mounted again. Services that the plugin provides and the plugins that inject
 * them are re-applied by Cordis itself. Reloads run one at a time, in order.
 */
export class Reloader {
  private readonly plugins = new Map<string, Mounted>();
  private readonly watchers = new Map<string, FSWatcher>();
  private readonly pending = new Set<string>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private queue: Promise<unknown> = Promise.resolve();
  private readonly external: readonly string[];
  private readonly baseRss = process.memoryUsage().rss;
  private swapCount = 0;
  private recycleReason: string | undefined;
  /** idle, watching, or stopped (disposed): one value instead of two flags */
  private phase: WatchPhase = WatchPhase.Idle;

  constructor(
    private readonly ctx: Context,
    private readonly options: ReloaderOptions,
  ) {
    this.external = [...DEFAULT_EXTERNAL, ...(options.external ?? [])];
  }

  /** Successful swaps since this reloader started. */
  get swaps(): number {
    return this.swapCount;
  }

  /** True when a recycle (a new process, state handed over) is advised; see `maxSwapsBeforeRecycle`. */
  get needsRecycle(): boolean {
    return this.recycleReason !== undefined;
  }

  get recycleAdvice(): string | undefined {
    return this.recycleReason;
  }

  /** The ids mounted now. */
  get ids(): string[] {
    return [...this.plugins.keys()];
  }

  has(id: string): boolean {
    return this.plugins.has(id);
  }

  /** The bundle hash and swap count of a mounted plugin. */
  infoOf(id: string): PluginInfo | undefined {
    const mounted = this.plugins.get(id);
    return mounted === undefined ? undefined : { hash: mounted.built.hash, file: mounted.built.file, swaps: mounted.swaps };
  }

  /** The Cordis fiber the plugin runs in now (absent while it is being swapped). */
  fiberOf(id: string): Fiber | undefined {
    const mounted = this.plugins.get(id);
    return mounted === undefined ? undefined : [...(this.ctx.registry.get(mounted.handle as never)?.fibers ?? [])][0];
  }

  private decorated(id: string, handle: PluginHandle): PluginHandle {
    return this.options.decorate === undefined ? handle : this.options.decorate(id, handle);
  }

  /** The bundle file a plugin is currently running from. */
  bundleOf(id: string): string | undefined {
    return this.plugins.get(id)?.built.file;
  }

  /** Mount a plugin from source for the first time. A failure leaves nothing registered. */
  add(spec: PluginSpec): Promise<ReloadResult> {
    return this.enqueue(async () => {
      const started = performance.now();
      if (this.phase === WatchPhase.Stopped) {
        return this.report(spec.id, started, "failed", { error: new KernelDisposedError(`adding "${spec.id}"`).message, stage: "mount" });
      }
      if (this.plugins.has(spec.id)) {
        return this.report(spec.id, started, "failed", { error: `plugin "${spec.id}" is already added`, stage: "mount" });
      }
      let built: Built;
      let handle: PluginHandle;
      try {
        built = await this.build(spec);
        handle = this.decorated(spec.id, pluginOf(built.exports));
      } catch (error) {
        return this.report(spec.id, started, "failed", failure(error));
      }
      try {
        await this.mount(handle, spec.config);
      } catch (error) {
        await this.unmount(handle);
        return this.report(spec.id, started, "failed", { error: describe(error), stage: "mount", hash: built.hash });
      }
      this.plugins.set(spec.id, { spec, built, handle, swaps: 0 });
      this.syncWatchers();
      return this.report(spec.id, started, "applied", { hash: built.hash });
    });
  }

  /** Dispose a plugin (its listeners, timers, services) and forget it; its bundles are deleted by the next `sweep`. */
  remove(id: string): Promise<boolean> {
    return this.enqueue(async () => {
      const mounted = this.plugins.get(id);
      if (mounted === undefined) {
        return false;
      }
      this.plugins.delete(id);
      await this.unmount(mounted.handle);
      this.syncWatchers();
      return true;
    });
  }

  /** Rebuild one plugin from its source and swap it in. Tell the reloader about a change with this, or let `watch` do it. */
  reload(id: string, options: { readonly force?: boolean } = {}): Promise<ReloadResult> {
    return this.enqueue(() => this.swap(id, options.force === true));
  }

  /** Reload every plugin whose build included this file (the entry itself, or a local dependency of it). */
  async fileChanged(file: string): Promise<ReloadResult[]> {
    const path = resolve(file);
    const affected = [...this.plugins].filter(([, mounted]) => mounted.built.deps.has(path)).map(([id]) => id);
    return Promise.all(affected.map((id) => this.reload(id)));
  }

  /** Watch the source folders of every plugin (and of their local dependencies) and reload on change, debounced. */
  watch(): void {
    this.phase = watchStep(this.phase, WatchEventKind.Watch);
    this.syncWatchers();
  }

  unwatch(): void {
    this.phase = watchStep(this.phase, WatchEventKind.Unwatch);
    this.syncWatchers();
  }

  get watching(): boolean {
    return this.phase === WatchPhase.Watching;
  }

  /** Delete stale bundles and collect garbage; advises a recycle when the policy says so. See `docs/RELOAD.md`. */
  async sweep(): Promise<SweepReport> {
    await this.queue.catch(() => undefined);
    const report = sweepCache({
      cacheDir: this.options.cacheDir,
      keep: new Set([...this.plugins.values()].map((mounted) => mounted.built.file)),
      swaps: this.swapCount,
      baseRss: this.baseRss,
      maxSwapsBeforeRecycle: this.options.maxSwapsBeforeRecycle ?? 500,
      maxRssGrowthMb: this.options.maxRssGrowthMb,
    });
    if (report.recycle !== undefined) {
      this.signalRecycle(report.recycle);
    }
    return report;
  }

  /** Stop watching and dispose every plugin this reloader mounted. */
  async dispose(): Promise<void> {
    this.phase = watchStep(this.phase, WatchEventKind.Stop);
    this.syncWatchers();
    clearTimeout(this.timer);
    await this.queue.catch(() => undefined);
    for (const [id, mounted] of [...this.plugins]) {
      this.plugins.delete(id);
      await this.unmount(mounted.handle);
    }
  }

  // --- internals ---

  private async swap(id: string, force: boolean): Promise<ReloadResult> {
    if (this.phase === WatchPhase.Stopped) {
      return this.report(id, performance.now(), "failed", { error: new KernelDisposedError(`reloading "${id}"`).message, stage: "build" });
    }
    if (!this.plugins.has(id)) {
      return this.report(id, performance.now(), "failed", { error: `unknown plugin "${id}"`, stage: "build" });
    }
    this.options.onSwap?.(id, { kind: SwapEventKind.Started });
    let lost: string | undefined;
    try {
      return await this.swapNow(id, force, (error) => {
        lost = error;
      });
    } finally {
      this.options.onSwap?.(id, lost === undefined ? { kind: SwapEventKind.Settled } : { kind: SwapEventKind.Lost, error: lost });
    }
  }

  private async swapNow(id: string, force: boolean, onLost: (error: string) => void): Promise<ReloadResult> {
    const started = performance.now();
    const current = this.plugins.get(id);
    if (current === undefined) {
      return this.report(id, started, "failed", { error: `unknown plugin "${id}"`, stage: "build" });
    }
    let built: Built;
    let handle: PluginHandle;
    try {
      built = await this.build(current.spec);
      handle = this.decorated(id, pluginOf(built.exports));
    } catch (error) {
      // the old plugin was never touched
      return this.report(id, started, "rolled-back", { ...failure(error), hash: current.built.hash });
    }
    if (built.hash === current.built.hash && !force) {
      current.built = { ...current.built, deps: built.deps };
      this.syncWatchers();
      return this.report(id, started, "unchanged", { hash: built.hash });
    }
    await this.unmount(current.handle);
    try {
      await this.mount(handle, current.spec.config);
    } catch (error) {
      await this.unmount(handle);
      let note = "";
      try {
        await this.mount(current.handle, current.spec.config);
      } catch (again) {
        note = ` (and the old version failed to come back: ${describe(again)})`;
        await this.unmount(current.handle);
        this.plugins.delete(id);
        onLost(describe(error) + note);
      }
      return this.report(id, started, "rolled-back", { error: describe(error) + note, stage: "mount", hash: current.built.hash });
    }
    this.plugins.set(id, { spec: current.spec, built, handle, swaps: current.swaps + 1 });
    this.swapCount += 1;
    this.syncWatchers();
    const max = this.options.maxSwapsBeforeRecycle ?? 500;
    if (this.swapCount >= max) {
      this.signalRecycle(`${this.swapCount} swaps reached maxSwapsBeforeRecycle (${max})`);
    }
    return this.report(id, started, "applied", { hash: built.hash });
  }

  private build(spec: PluginSpec): Promise<Built> {
    return buildPlugin({ id: spec.id, entry: spec.entry, cacheDir: this.options.cacheDir, external: this.external, ...(this.options.shared === undefined ? {} : { shared: this.options.shared }) });
  }

  /** Mount and wait for the plugin's own `apply` to finish; a throw in it rejects here. */
  private async mount(handle: PluginHandle, config: unknown): Promise<void> {
    await (this.ctx.plugin as unknown as (plugin: unknown, config?: unknown) => Promise<unknown>)(handle, config);
  }

  /** Dispose a plugin and wait until every listener, timer and service it registered has been undone. */
  private async unmount(handle: PluginHandle): Promise<void> {
    const fibers = [...(this.ctx.registry.get(handle as never)?.fibers ?? [])];
    this.ctx.registry.delete(handle as never);
    await Promise.all(fibers.map(async (fiber) => {
      await fiber.dispose();
      while (fiber.inertia) {
        await fiber.inertia;
      }
    }));
  }

  private signalRecycle(reason: string): void {
    if (this.recycleReason === undefined) {
      this.recycleReason = reason;
      this.options.onRecycle?.(reason);
    }
  }

  private report(id: string, started: number, status: ReloadStatus, extra: { error?: string; stage?: ReloadResult["stage"]; hash?: string } = {}): ReloadResult {
    const result: ReloadResult = { id, status, ms: Math.round(performance.now() - started), swaps: this.swapCount, ...extra };
    this.options.onResult?.(result);
    return result;
  }

  private enqueue<T>(job: () => Promise<T>): Promise<T> {
    const next = this.queue.then(job, job);
    this.queue = next.catch(() => undefined);
    return next;
  }

  /** Keep one non-recursive watcher per folder that holds a source file of a mounted plugin. */
  private syncWatchers(): void {
    const wanted = new Set<string>();
    if (this.phase === WatchPhase.Watching) {
      for (const mounted of this.plugins.values()) {
        for (const file of mounted.built.deps) {
          wanted.add(dirname(file));
        }
      }
    }
    for (const [dir, watcher] of this.watchers) {
      if (!wanted.has(dir)) {
        watcher.close();
        this.watchers.delete(dir);
      }
    }
    for (const dir of wanted) {
      if (this.watchers.has(dir) || !existsSync(dir)) {
        continue;
      }
      try {
        this.watchers.set(
          dir,
          watch(dir, (_event, name) => {
            if (name !== null) {
              this.pending.add(join(dir, String(name)));
              clearTimeout(this.timer);
              this.timer = setTimeout(() => void this.flush(), this.options.debounceMs ?? 50);
            }
          }),
        );
      } catch {
        // a folder that cannot be watched is simply not watched: `reload(id)` still works
      }
    }
  }

  private async flush(): Promise<void> {
    const files = [...this.pending].map((file) => resolve(file));
    this.pending.clear();
    const hit = new Set<string>();
    for (const file of files) {
      for (const [id, mounted] of this.plugins) {
        if (mounted.built.deps.has(file)) {
          hit.add(id);
        }
      }
    }
    const lane = this.options.lane ?? (<T,>(_id: string, work: () => Promise<T>): Promise<T> => work());
    await Promise.all([...hit].map((id) => lane(id, () => this.reload(id))));
  }
}
