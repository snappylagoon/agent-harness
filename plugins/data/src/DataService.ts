import { createHash } from "node:crypto";
import { AiErrorCode, Service, liveClock } from "@agent-harness/plugin-sdk";
import type {
  PluginDataApi,
  PluginCollectionManifest,
  PluginDataLifecycle,
  PluginDataLifecycleEvent,
  Context,
  IDataService,
  PluginCollectionRecord,
  ISessionUnitOfWork,
  IFileStore,
  MemoryEmbedding,
} from "@agent-harness/plugin-sdk";
import { dataBindings, storageOf } from "./HostBindings";
import { WriteRate, effectiveLimits } from "./Budget";
import type { BudgetLimits } from "./Budget";
import { PluginCollection } from "./PluginCollection";
import { needsAsk } from "./Consent";
import type { ConsentAction, ConsentAsk } from "./Consent";
import { FileRuntime, sweepFiles } from "./PluginFiles";
import type { PluginFileTarget } from "./PluginFiles";
import { modelEmbedder } from "./ModelEmbedder";
import { VectorDrain } from "./VectorDrain";
import { PluginVectorPort } from "./VectorPort";
import type { TextEmbedder } from "./VectorPort";

export interface IDataOptions {
  readonly maxRows?: number;
  readonly maxBytes?: number;
  readonly ratePerMinute?: number;
  readonly maxFileBytes?: number;
  readonly graceSeconds?: number;
  readonly gcIntervalSeconds?: number;
  readonly apiAllow?: readonly string[];
  readonly consent?: ConsentAsk;
}

export interface PluginCollectionSummary {
  readonly plugin: string;
  readonly name: string;
  readonly tier: string;
  readonly scopes: readonly string[];
  readonly schemaVersion: number;
  readonly api: PluginDataApi;
  readonly apiLevel: PluginDataApi;
  readonly access: "read" | "write";
}

const DEFAULT_GRACE_SECONDS = 86_400;
const DEFAULT_GC_INTERVAL_SECONDS = 3_600;

const DEFAULT_TENANT = "default";
export const EVENT_PRUNE_INTERVAL_MS = 60 * 60 * 1000;

export function manifestChecksum(manifest: PluginCollectionManifest): string {
  const body = JSON.stringify({ tier: manifest.tier, schema: manifest.schema, fields: manifest.fields ?? null });
  return createHash("sha256").update(body).digest("hex");
}

function lifecycleOf(record: PluginCollectionRecord): PluginDataLifecycle {
  const version = record.schemaVersion;
  switch (record.state) {
    case dataBindings().PluginDataState.Active:
      return { state: dataBindings().PluginDataState.Active, version };
    case dataBindings().PluginDataState.Disabled:
      return { state: dataBindings().PluginDataState.Disabled, version };
    case dataBindings().PluginDataState.Removing:
      return { state: dataBindings().PluginDataState.Removing, version };
    case dataBindings().PluginDataState.Removed:
      return { state: dataBindings().PluginDataState.Removed };
    case dataBindings().PluginDataState.Failed:
      return { state: dataBindings().PluginDataState.Failed, reason: "a failed declaration", serving_version: version, failed_version: version };
    default:
      return { state: dataBindings().PluginDataState.Declared, version };
  }
}

function step(state: PluginDataLifecycle, event: PluginDataLifecycleEvent): PluginDataLifecycle {
  const next = dataBindings().transitionCollection(state, event);
  if (!next.applied) {
    throw new (dataBindings().SessionConflict)(AiErrorCode.InvalidInput, `the collection is ${state.state}: ${event.kind} is not possible`, { state: state.state, event: event.kind });
  }
  return next.state;
}

const stateName = (state: PluginDataLifecycle): string => state.state;

const CleanupPhase = { Open: "open", Closing: "closing", Closed: "closed" } as const;

export class DataService extends Service implements IDataService {
  private cleanupPhase: (typeof CleanupPhase)[keyof typeof CleanupPhase] = CleanupPhase.Open;
  private readonly cleanupPending = new Set<Promise<void>>();
  private readonly cleanupTimers = new Set<ReturnType<typeof setInterval>>();
  private sweeping: Promise<number> | null = null;
  private readonly validator = dataBindings().createSchemaValidator();
  private readonly rate: WriteRate;
  private readonly defaults: BudgetLimits;
  private readonly files: FileRuntime;
  private readonly graceSeconds: number;
  private readonly live = new Map<string, PluginCollection>();
  private readonly apiAllow: ReadonlySet<string>;
  private readonly consent: ConsentAsk | undefined;
  private readonly granted = new Set<string>();

  constructor(
    ctx: Context,
    options: IDataOptions,
  ) {
    super(ctx, "data");
    this.apiAllow = new Set(options.apiAllow ?? []);
    this.consent = options.consent;
    const clock = liveClock(ctx);
    this.rate = new WriteRate(() => clock.now(), options.ratePerMinute);
    this.graceSeconds = options.graceSeconds ?? DEFAULT_GRACE_SECONDS;
    this.files = new FileRuntime(
      () => ((ctx as Context).get("files")?.store as IFileStore | undefined) ?? null,
      () => clock.now().getTime(),
      options.maxFileBytes,
      () => this.beginCleanupActivity(),
    );
    const every = options.gcIntervalSeconds ?? DEFAULT_GC_INTERVAL_SECONDS;
    if (every > 0) {
      ctx.effect(() => {
        const timer = setInterval(() => void this.sweepFiles().catch(() => undefined), every * 1000);
        timer.unref?.();
        this.cleanupTimers.add(timer);
        return () => this.disposeCleanup();
      });
    }
    this.defaults = {
      ...(options.maxRows === undefined ? {} : { maxRows: options.maxRows }),
      ...(options.maxBytes === undefined ? {} : { maxBytes: options.maxBytes }),
    };
    this.now = () => clock.now();
    (ctx as Context).effect(() => {
      const timer = setInterval(() => void this.pruneEvents().catch(() => undefined), EVENT_PRUNE_INTERVAL_MS);
      timer.unref();
      this.cleanupTimers.add(timer);
      return () => this.disposeCleanup();
    });
  }

  private readonly now: () => Date;

  beginCleanupActivity(): () => void {
    if (this.cleanupPhase !== CleanupPhase.Open) throw new Error("plugin data cleanup admission is closed");
    let complete!: () => void;
    const pending = new Promise<void>(resolve => { complete = resolve; });
    this.cleanupPending.add(pending);
    return () => { this.cleanupPending.delete(pending); complete(); };
  }

  beginCleanupShutdown(): void {
    if (this.cleanupPhase !== CleanupPhase.Open) return;
    this.cleanupPhase = CleanupPhase.Closing;
    for (const timer of this.cleanupTimers) clearInterval(timer);
    this.cleanupTimers.clear();
  }

  async closeCleanup(): Promise<{ phase: "closing" | "closed"; pending: number }> {
    this.beginCleanupShutdown();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([Promise.allSettled([...this.cleanupPending]), new Promise<void>(resolve => { timer = setTimeout(resolve, 2000); })]);
      if (this.cleanupPending.size === 0) this.cleanupPhase = CleanupPhase.Closed;
      return { phase: this.cleanupPhase === CleanupPhase.Closed ? "closed" : "closing", pending: this.cleanupPending.size };
    } finally { if (timer !== undefined) clearTimeout(timer); }
  }

  private async disposeCleanup(): Promise<void> {
    const report = await this.closeCleanup();
    if (report.phase !== "closed") throw new Error("plugin data shutdown pending: " + report.pending + " operation(s); dependencies must remain mounted");
  }

  private async cleanupWork<T>(work: () => Promise<T>): Promise<T> {
    const finish = this.beginCleanupActivity();
    try { return await work(); } finally { finish(); }
  }

  pruneEvents(): Promise<number> { return this.cleanupWork(() => this.pruneEventsNow()); }

  private async pruneEventsNow(): Promise<number> {
    const uow = await this.open();
    try {
      const removed = await uow.pluginData.pruneEvents(this.now());
      await uow.commit();
      return removed;
    } catch (error) {
      await uow.rollback();
      throw error;
    } finally {
      await uow[Symbol.asyncDispose]();
    }
  }

  private get tenant(): string {
    return (this.ctx as Context).get("tenant")?.tenant ?? DEFAULT_TENANT;
  }

  private open(): Promise<ISessionUnitOfWork> {
    return storageOf(this.ctx as Context).unitOfWork("data.service");
  }

  async collection(plugin: string, raw: unknown): Promise<PluginCollection> {
    const parsed = dataBindings().parsePluginCollection(raw, plugin);
    if (!parsed.ok) {
      const text = parsed.errors.map((e) => `${e.path === "" ? "(manifest)" : e.path}: ${e.message}`).join("; ");
      throw new (dataBindings().SessionConflict)(AiErrorCode.InvalidInput, `invalid collection manifest: ${text}`, { errors: parsed.errors });
    }
    const manifest = parsed.manifest;
    if (manifest.tier === dataBindings().PluginDataTier.Table && manifest.vector !== undefined) {
      throw new (dataBindings().SessionConflict)(AiErrorCode.InvalidInput, "a vector field is not served on the table tier yet: declare the document tier", { tier: manifest.tier });
    }
    if (!(await this.stored(plugin, manifest.name))) {
      await this.consentTo(plugin, "create_collection", manifest.name);
    }
    await this.declare(plugin, manifest);
    const vectors = manifest.vector === undefined ? undefined : await this.vectorsOf(plugin, manifest);
    const deps = {
      open: () => this.open(),
      tenant: () => this.tenant,
      validator: this.validator,
      limits: effectiveLimits(manifest.limits, this.defaults),
      rate: this.rate,
      files: this.files,
      ...(vectors === undefined ? {} : { vectors }),
    };
    const handle = new PluginCollection(plugin, manifest, deps);
    this.live.set(`${plugin}/${manifest.name}`, handle);
    return handle;
  }

  collections(plugin?: string): readonly PluginCollectionSummary[] {
    return [...this.live.values()]
      .filter((handle) => plugin === undefined || handle.plugin === plugin)
      .map((handle) => this.summary(handle))
      .sort((a, b) => `${a.plugin}/${a.name}`.localeCompare(`${b.plugin}/${b.name}`));
  }

  find(plugin: string, collection: string): PluginCollection | undefined {
    return this.live.get(`${plugin}/${collection}`);
  }

  apiLevel(plugin: string, collection: string): PluginDataApi {
    const handle = this.live.get(`${plugin}/${collection}`);
    const allowed = this.apiAllow.has("*") || this.apiAllow.has(`${plugin}/${collection}`);
    return handle === undefined || !allowed ? dataBindings().PluginDataApi.None : handle.manifest.api;
  }

  private summary(handle: PluginCollection): PluginCollectionSummary {
    const { manifest } = handle;
    return {
      plugin: handle.plugin,
      name: manifest.name,
      tier: manifest.tier,
      scopes: manifest.scopes,
      schemaVersion: manifest.schema_version,
      api: manifest.api,
      apiLevel: this.apiLevel(handle.plugin, manifest.name),
      access: manifest.api === dataBindings().PluginDataApi.ReadWrite ? "write" : "read",
    };
  }

  declaredData(plugin: string): { readonly collections: readonly { name: string; tier: string; scopes: readonly string[]; api: string }[]; readonly files: boolean; readonly vectors: boolean } {
    const handles = [...this.live.values()].filter((handle) => handle.plugin === plugin);
    const fieldTypes = handles.flatMap((handle) => Object.values(handle.manifest.fields ?? {}).map((field) => field.type as string));
    return {
      collections: handles.map(({ manifest }) => ({ name: manifest.name, tier: manifest.tier, scopes: manifest.scopes, api: manifest.api })).sort((a, b) => a.name.localeCompare(b.name)),
      files: handles.some(({ manifest }) => manifest.file !== undefined) || fieldTypes.includes("file"),
      vectors: handles.some(({ manifest }) => manifest.vector !== undefined) || fieldTypes.includes("vector"),
    };
  }

  private async stored(plugin: string, collection: string): Promise<boolean> {
    const uow = await this.open();
    try {
      return (await uow.pluginData.getCollection(this.tenant, plugin, collection)) !== null;
    } finally {
      await uow[Symbol.asyncDispose]();
    }
  }

  private async consentTo(plugin: string, action: ConsentAction, collection: string): Promise<void> {
    const key = `${plugin}/${action}`;
    if (this.consent === undefined || !needsAsk({ action, initiator: "person", alreadyGranted: this.granted.has(key) })) {
      return;
    }
    const duration = await this.consent({ plugin, action, collection });
    if (duration === null) {
      throw new (dataBindings().SessionConflict)(AiErrorCode.ApprovalDenied, `${action} was not allowed for ${plugin}`, { plugin, action });
    }
    if (duration !== dataBindings().AiApprovalDuration.Once) {
      this.granted.add(key);
    }
  }

  sweepFiles(options: { readonly graceSeconds?: number } = {}): Promise<number> {
    if (this.cleanupPhase !== CleanupPhase.Open) return Promise.reject(new Error("plugin file sweep admission is closed"));
    if (this.sweeping !== null) return this.sweeping;
    const actual = this.cleanupWork(() => sweepFiles(this.files, () => this.open(), { graceSeconds: options.graceSeconds ?? this.graceSeconds }));
    this.sweeping = actual;
    const settled = () => { if (this.sweeping === actual) this.sweeping = null; };
    void actual.then(settled, settled);
    return actual;
  }

  verifyPresign(token: string): PluginFileTarget | null {
    const target = this.files.verify(token);
    return target !== null && target.tenant === this.tenant ? target : null;
  }

  private async vectorsOf(plugin: string, manifest: PluginCollectionManifest): Promise<{ port: PluginVectorPort; drain: VectorDrain }> {
    const spec = manifest.vector as NonNullable<PluginCollectionManifest["vector"]>;
    const embedder = (): TextEmbedder | null => {
      const seam = (this.ctx as Context).get("embedding") as { embeddingFor?: (model?: string, dimensions?: number) => MemoryEmbedding | null } | undefined;
      const setting = seam?.embeddingFor?.(spec.model, spec.dimension) ?? null;
      return setting === null ? null : modelEmbedder(this.ctx as Context, setting, () => this.tenant, () => this.open(), liveClock(this.ctx as Context));
    };
    const common = { plugin, collection: manifest.name, from: spec.from, open: () => this.open(), tenant: () => this.tenant, embedder };
    const port = new PluginVectorPort(common);
    await port.ensure({ model: spec.model, dimension: spec.dimension, metric: spec.metric });
    return { port, drain: new VectorDrain(port, common) };
  }

  private async declare(plugin: string, manifest: PluginCollectionManifest): Promise<void> {
    const tenant = this.tenant;
    const checksum = manifestChecksum(manifest);
    const uow = await this.open();
    try {
      const stored = await uow.pluginData.getCollection(tenant, plugin, manifest.name);
      if (stored !== null && stored.schemaVersion > manifest.schema_version) {
        throw new (dataBindings().SessionConflict)(AiErrorCode.InvalidInput, `the stored schema version ${stored.schemaVersion} is newer than ${manifest.schema_version}`, {
          stored: stored.schemaVersion,
        });
      }
      let state: PluginDataLifecycle = stored === null ? { state: dataBindings().PluginDataState.Declared, version: 0 } : lifecycleOf(stored);
      if (state.state === dataBindings().PluginDataState.Removed) {
        state = step(state, { kind: dataBindings().PluginDataEventKind.Declare, version: manifest.schema_version });
      }
      if (state.state === dataBindings().PluginDataState.Disabled) {
        state = step(state, { kind: dataBindings().PluginDataEventKind.Enable });
      }
      const base = { tenant, plugin, name: manifest.name, tier: manifest.tier, checksum };
      state = step(state, { kind: dataBindings().PluginDataEventKind.MigrationStarted, to_version: manifest.schema_version });
      const serving = stored?.schemaVersion ?? 0;
      try {
        if (stored?.tier === dataBindings().PluginDataTier.Table && manifest.tier !== dataBindings().PluginDataTier.Table) {
          throw new (dataBindings().SessionConflict)(AiErrorCode.InvalidInput, "a table collection cannot move back to the document tier", { tier: manifest.tier });
        }
        await uow.pluginData.recordMigration(dataBindings().newPluginMigration({ tenant, plugin, collection: manifest.name, version: manifest.schema_version, checksum }));
        if (manifest.tier === dataBindings().PluginDataTier.Table) {
          await this.migrateTable(uow, plugin, manifest, stored, serving);
        }
      } catch (error) {
        await uow.rollback();
        const reason = error instanceof Error ? error.message : String(error);
        const failed = step(state, { kind: dataBindings().PluginDataEventKind.MigrationFailed, version: manifest.schema_version, reason });
        const again = await this.open();
        try {
          await again.pluginData.putCollection(
            dataBindings().newPluginCollection({ ...base, schemaVersion: serving, state: stateName(failed), checksum: stored?.checksum ?? checksum }),
          );
          await again.commit();
        } finally {
          await again[Symbol.asyncDispose]();
        }
        throw error;
      }
      state = step(state, { kind: dataBindings().PluginDataEventKind.MigrationSucceeded, version: manifest.schema_version });
      await uow.pluginData.putCollection(dataBindings().newPluginCollection({ ...base, schemaVersion: manifest.schema_version, state: stateName(state) }));
      await uow.commit();
    } catch (error) {
      await uow.rollback();
      throw error;
    } finally {
      await uow[Symbol.asyncDispose]();
    }
  }

  private async migrateTable(uow: ISessionUnitOfWork, plugin: string, manifest: PluginCollectionManifest, stored: PluginCollectionRecord | null, serving: number): Promise<void> {
    const fresh = stored === null || stored.tier !== dataBindings().PluginDataTier.Table || stored.state === dataBindings().PluginDataState.Removed;
    if (!fresh && serving >= manifest.schema_version) {
      return;
    }
    const table = uow.pluginTable({ plugin, manifest });
    const steps = (manifest.migrations ?? []).filter((m) => m.version > serving && m.version <= manifest.schema_version);
    await table.migrate(steps);
    if (stored !== null && stored.tier === dataBindings().PluginDataTier.Document && stored.state !== dataBindings().PluginDataState.Removed) {
      await table.adopt(await uow.pluginData.takeRecords({ tenant: this.tenant, plugin, collection: manifest.name }));
    }
  }

  async disable(plugin: string, collection: string): Promise<void> {
    this.live.delete(`${plugin}/${collection}`);
    await this.moveState(plugin, collection, (state) => step(state, { kind: dataBindings().PluginDataEventKind.Disable }));
  }

  async purge(plugin: string, collection: string): Promise<number> {
    let removed = 0;
    await this.consentTo(plugin, "purge", collection);
    this.live.delete(`${plugin}/${collection}`);
    const tenant = this.tenant;
    const uow = await this.open();
    try {
      const stored = await uow.pluginData.getCollection(tenant, plugin, collection);
      if (stored === null || stored.state === dataBindings().PluginDataState.Removed) {
        return 0;
      }
      const removing = step(lifecycleOf(stored), { kind: dataBindings().PluginDataEventKind.RemoveRequested });
      await uow.pluginData.putCollection({ ...stored, state: stateName(removing) });
      for (const sha256 of await uow.pluginData.referencedHashes({ tenant, plugin, collection })) {
        this.files.drop({ tenant, plugin, collection }, sha256);
      }
      removed = await uow.pluginData.purge({ tenant, plugin, collection });
      if (stored.tier === dataBindings().PluginDataTier.Table) {
        const table = uow.pluginTable({ plugin, manifest: { name: collection } as PluginCollectionManifest });
        removed = await table.purge({ tenant, plugin, collection });
        await table.dropTable();
      }
      await new PluginVectorPort({ plugin, collection, from: "", open: () => this.open(), tenant: () => tenant, embedder: () => null }).purge(uow);
      const done = step(removing, { kind: dataBindings().PluginDataEventKind.RemoveCompleted });
      await uow.pluginData.putCollection({ ...stored, state: stateName(done) });
      await uow.commit();
      return removed;
    } catch (error) {
      await uow.rollback();
      throw error;
    } finally {
      await uow[Symbol.asyncDispose]();
    }
  }

  private async moveState(plugin: string, collection: string, to: (state: PluginDataLifecycle) => PluginDataLifecycle): Promise<void> {
    const uow = await this.open();
    try {
      const stored = await uow.pluginData.getCollection(this.tenant, plugin, collection);
      if (stored !== null) {
        await uow.pluginData.putCollection({ ...stored, state: stateName(to(lifecycleOf(stored))) });
        await uow.commit();
      }
    } catch (error) {
      await uow.rollback();
      throw error;
    } finally {
      await uow[Symbol.asyncDispose]();
    }
  }
}

export function dataOf(ctx: Context): DataService {
  return ctx.data as DataService;
}
