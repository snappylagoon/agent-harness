import type { Context, Fiber } from "@deepseek-ai/cordis";
import { type FSWatcher, existsSync, watch } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { type Built, buildPlugin, describe } from "./Bundle";
import { hostReleaseOf, normalizeHostReleases } from "./HostReleases";
import type { HostReleaseRoot } from "./HostReleases";
import { KernelDisposedError, WatchEventKind, WatchPhase, watchStep } from "../Phases";
import { type SweepReport, sweepCache } from "./Sweep";

export type PluginSpec = { readonly id: string; readonly entry: string; readonly config?: unknown };

export type ReloadStatus =
  | "applied"
  | "unchanged"
  | "rolled-back"
  | "failed";

export type ReloadResult = {
  readonly id: string;
  readonly status: ReloadStatus;
  readonly hash?: string;
  readonly error?: string;
  readonly stage?: "build" | "load" | "mount";
  readonly ms: number;
  readonly swaps: number;
};

export type ReloaderOptions = {
  readonly cacheDir: string;
  readonly external?: readonly string[];
  readonly shared?: readonly string[];
  readonly sharedModules?: readonly string[];
  /** Exact host-supplied official release folders whose entries keep their release module identity. */
  readonly hostReleases?: readonly string[];
  readonly debounceMs?: number;
  readonly maxSwapsBeforeRecycle?: number;
  readonly maxRssGrowthMb?: number;
  readonly onRecycle?: (reason: string) => void;
  readonly decorate?: (id: string, handle: PluginHandle) => PluginHandle;
  readonly onResult?: (result: ReloadResult) => void;
  readonly onSwap?: (id: string, swap: SwapEvent) => void;
  readonly lane?: <T>(id: string, work: () => Promise<T>) => Promise<T>;
};

export const SwapEventKind = {
  Started: "started",
  Settled: "settled",
  Lost: "lost",
} as const;
export type SwapEventKind = (typeof SwapEventKind)[keyof typeof SwapEventKind];
export type SwapEvent = { readonly kind: typeof SwapEventKind.Started | typeof SwapEventKind.Settled } | { readonly kind: typeof SwapEventKind.Lost; readonly error: string };

export type PluginHandle = { readonly apply: (...args: never[]) => unknown; readonly name?: string };

type Mounted = { readonly spec: PluginSpec; built: Built; handle: PluginHandle; swaps: number };

export type PluginInfo = { readonly hash: string; readonly file: string; readonly swaps: number };

const DEFAULT_EXTERNAL = ["@snappylagoon/core", "@snappylagoon/core/*", "@deepseek-ai/cordis", "@deepseek-ai/cordis/*", "@agent-harness/*", "@harness/kernel", "zod"];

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

export class Reloader {
  private readonly plugins = new Map<string, Mounted>();
  private readonly watchers = new Map<string, FSWatcher>();
  private readonly pending = new Set<string>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private queue: Promise<unknown> = Promise.resolve();
  private readonly external: readonly string[];
  private readonly hostReleases: readonly HostReleaseRoot[];
  private readonly baseRss = process.memoryUsage().rss;
  private swapCount = 0;
  private recycleReason: string | undefined;
  private phase: WatchPhase = WatchPhase.Idle;

  constructor(
    private readonly ctx: Context,
    private readonly options: ReloaderOptions,
  ) {
    this.external = [...DEFAULT_EXTERNAL, ...(options.external ?? [])];
    this.hostReleases = normalizeHostReleases(options.hostReleases ?? []);
  }

  get swaps(): number {
    return this.swapCount;
  }

  get needsRecycle(): boolean {
    return this.recycleReason !== undefined;
  }

  get recycleAdvice(): string | undefined {
    return this.recycleReason;
  }

  get ids(): string[] {
    return [...this.plugins.keys()];
  }

  has(id: string): boolean {
    return this.plugins.has(id);
  }

  infoOf(id: string): PluginInfo | undefined {
    const mounted = this.plugins.get(id);
    return mounted === undefined ? undefined : { hash: mounted.built.hash, file: mounted.built.file, swaps: mounted.swaps };
  }

  fiberOf(id: string): Fiber | undefined {
    const mounted = this.plugins.get(id);
    return mounted === undefined ? undefined : [...(this.ctx.registry.get(mounted.handle as never)?.fibers ?? [])][0];
  }

  private decorated(id: string, handle: PluginHandle): PluginHandle {
    return this.options.decorate === undefined ? handle : this.options.decorate(id, handle);
  }

  bundleOf(id: string): string | undefined {
    return this.plugins.get(id)?.built.file;
  }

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

  reload(id: string, options: { readonly force?: boolean } = {}): Promise<ReloadResult> {
    return this.enqueue(() => this.swap(id, options.force === true));
  }

  async fileChanged(file: string): Promise<ReloadResult[]> {
    const path = resolve(file);
    const affected = [...this.plugins].filter(([, mounted]) => mounted.built.deps.has(path)).map(([id]) => id);
    return Promise.all(affected.map((id) => this.reload(id)));
  }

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
    const shared = this.options.shared === undefined ? [] : [...this.options.shared];
    const release = hostReleaseOf(spec.entry, this.hostReleases);
    if (release !== undefined) {
      shared.push(release);
    }
    return buildPlugin({
      id: spec.id,
      entry: spec.entry,
      cacheDir: this.options.cacheDir,
      external: this.external,
      ...(shared.length === 0 ? {} : { shared }),
      ...(this.options.sharedModules === undefined ? {} : { sharedModules: this.options.sharedModules }),
    });
  }

  private async mount(handle: PluginHandle, config: unknown): Promise<void> {
    await (this.ctx.plugin as unknown as (plugin: unknown, config?: unknown) => Promise<unknown>)(handle, config);
  }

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
