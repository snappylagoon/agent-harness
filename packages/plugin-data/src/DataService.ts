import { createHash } from "node:crypto";

import {
  AiApprovalDuration,
  AiErrorCode,
  PluginDataEventKind as E,
  PluginDataState as S,
  PluginDataApi,
  PluginDataTier,
  createSchemaValidator,
  parsePluginCollection,
  transitionCollection,
} from "@agent-harness/core";
import type { PluginCollectionManifest, PluginDataLifecycle, PluginDataLifecycleEvent } from "@agent-harness/core";
import { Service, liveClock } from "@agent-harness/kernel";
import type { Context, IDataService } from "@agent-harness/kernel";
import { newPluginCollection, newPluginMigration } from "@agent-harness/sessions";
import type { PluginCollectionRecord } from "@agent-harness/sessions";
import { SessionConflict } from "@agent-harness/sessions/Errors";
import type { ISessionUnitOfWork } from "@agent-harness/sessions/repositories/UnitOfWork";
import { storageOf } from "@agent-harness/plugin-storage/Storage";

import { WriteRate, effectiveLimits } from "./Budget";
import type { BudgetLimits } from "./Budget";
import { PluginCollection } from "./PluginCollection";
import { needsAsk } from "./Consent";
import type { ConsentAction, ConsentAsk } from "./Consent";
import { FileRuntime, sweepFiles } from "./PluginFiles";
import type { PluginFileTarget } from "./PluginFiles";
import type { IFileStore } from "@agent-harness/sessions/FileStores";
import { modelEmbedder } from "./ModelEmbedder";
import { VectorDrain } from "./VectorDrain";
import { PluginVectorPort } from "./VectorPort";
import type { TextEmbedder } from "./VectorPort";
import type { MemoryEmbedding } from "@agent-harness/sessions/MemoryQuery";

/** Plain data only (docs/BUNDLE_CONTRACT.md): the default ceilings of a collection whose manifest sets none. */
export interface IDataOptions {
  readonly maxRows?: number;
  readonly maxBytes?: number;
  /** Writes per plugin in any minute. */
  readonly ratePerMinute?: number;
  /** The most bytes the files of one collection may hold (distinct blobs, all scopes). No ceiling when left out. */
  readonly maxFileBytes?: number;
  /** How old a dropped blob must be before the sweep may delete it (default 86400). */
  readonly graceSeconds?: number;
  /** Seconds between two sweeps (default 3600; 0 turns the timer off). */
  readonly gcIntervalSeconds?: number;
  /**
   * The collections the public API may serve (the user's switch, default none): `<plugin>/<collection>` entries, or `*` for every
   * collection that asks for it. A collection is on the API only when its manifest `api` is `read` or `read_write` AND it is allowed here.
   */
  readonly apiAllow?: readonly string[];
  /**
   * Asks the person once before a create-collection or a purge (the answer is remembered per plugin and action). Left out: the
   * action is allowed, as on an unattended path. Not plain data: a host supplies it as `{ source: () => value }`.
   */
  readonly consent?: ConsentAsk;
}

/** What a live collection is, as the registry and the public API list it. */
export interface PluginCollectionSummary {
  readonly plugin: string;
  readonly name: string;
  readonly tier: string;
  readonly scopes: readonly string[];
  readonly schemaVersion: number;
  /** What the manifest asks of the public API. */
  readonly api: PluginDataApi;
  /** What the public API serves after the user's switch: `none` when the collection is not allowed. */
  readonly apiLevel: PluginDataApi;
  /** `write` when the manifest lets the API write the collection (`read_write`), else `read`: the flag plugin tools that write look at. */
  readonly access: "read" | "write";
}

const DEFAULT_GRACE_SECONDS = 86_400;
const DEFAULT_GC_INTERVAL_SECONDS = 3_600;

const DEFAULT_TENANT = "default";
/** How often the retention of the change events runs: a bounded timer, never a tight loop. */
export const EVENT_PRUNE_INTERVAL_MS = 60 * 60 * 1000;

/** The checksum of what a schema version means: a plugin that edits its schema without a new `schema_version` is refused. */
export function manifestChecksum(manifest: PluginCollectionManifest): string {
  const body = JSON.stringify({ tier: manifest.tier, schema: manifest.schema, fields: manifest.fields ?? null });
  return createHash("sha256").update(body).digest("hex");
}

/** The lifecycle a ledger row stands for. */
function lifecycleOf(record: PluginCollectionRecord): PluginDataLifecycle {
  const version = record.schemaVersion;
  switch (record.state) {
    case S.Active:
      return { state: S.Active, version };
    case S.Disabled:
      return { state: S.Disabled, version };
    case S.Removing:
      return { state: S.Removing, version };
    case S.Removed:
      return { state: S.Removed };
    case S.Failed:
      return { state: S.Failed, reason: "a failed declaration", serving_version: version, failed_version: version };
    default:
      return { state: S.Declared, version };
  }
}

function step(state: PluginDataLifecycle, event: PluginDataLifecycleEvent): PluginDataLifecycle {
  const next = transitionCollection(state, event);
  if (!next.applied) {
    throw new SessionConflict(AiErrorCode.InvalidInput, `the collection is ${state.state}: ${event.kind} is not possible`, { state: state.state, event: event.kind });
  }
  return next.state;
}

const stateName = (state: PluginDataLifecycle): string => state.state;

/**
 * `ctx.data`: declares collections and hands out their handles. A declaration runs the migration ledger (declared, migrating,
 * active). Unmounting keeps the data; `purge` is the one way to remove it.
 */
export class DataService extends Service implements IDataService {
  private readonly validator = createSchemaValidator();
  private readonly rate: WriteRate;
  private readonly defaults: BudgetLimits;
  private readonly files: FileRuntime;
  private readonly graceSeconds: number;
  /** The live collections by `<plugin>/<collection>`: a declaration adds one, an unmount or a purge removes it. */
  private readonly live = new Map<string, PluginCollection>();
  private readonly apiAllow: ReadonlySet<string>;
  private readonly consent: ConsentAsk | undefined;
  /** The actions the person granted, `<plugin>/<action>`. */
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
    // the files seam is optional and read at each use
    this.files = new FileRuntime(
      () => ((ctx as Context).get("files")?.store as IFileStore | undefined) ?? null,
      () => clock.now().getTime(),
      options.maxFileBytes,
    );
    const every = options.gcIntervalSeconds ?? DEFAULT_GC_INTERVAL_SECONDS;
    if (every > 0) {
      ctx.effect(() => {
        const timer = setInterval(() => void this.sweepFiles().catch(() => undefined), every * 1000);
        timer.unref?.();
        return () => clearInterval(timer);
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
      return () => clearInterval(timer);
    });
  }

  private readonly now: () => Date;

  /** The retention of the change events (7 days, the newest 100000 per tenant); how many went. Runs on the timer; callable by hand. */
  async pruneEvents(): Promise<number> {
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
    return storageOf(this.ctx as Context).unitOfWork();
  }

  /**
   * Declares the collection `raw.name` of the plugin `plugin` (the caller's own name, never read from the manifest). Raises
   * `invalid_input` with the paths of a bad manifest, `checksum_mismatch` when the schema changed under the same version (the
   * ledger then says `failed` and the previous version stays served). The table tier runs its DDL in the declaration; a failed one
   * rolls back and the previous version stays served.
   */
  async collection(plugin: string, raw: unknown): Promise<PluginCollection> {
    const parsed = parsePluginCollection(raw, plugin);
    if (!parsed.ok) {
      const text = parsed.errors.map((e) => `${e.path === "" ? "(manifest)" : e.path}: ${e.message}`).join("; ");
      throw new SessionConflict(AiErrorCode.InvalidInput, `invalid collection manifest: ${text}`, { errors: parsed.errors });
    }
    const manifest = parsed.manifest;
    if (manifest.tier === PluginDataTier.Table && manifest.vector !== undefined) {
      // the vector port and drain read the document rows: a table with vectors is a later step
      throw new SessionConflict(AiErrorCode.InvalidInput, "a vector field is not served on the table tier yet: declare the document tier", { tier: manifest.tier });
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

  /** The live collections (read-only), by plugin then name, of one plugin or of all. */
  collections(plugin?: string): readonly PluginCollectionSummary[] {
    return [...this.live.values()]
      .filter((handle) => plugin === undefined || handle.plugin === plugin)
      .map((handle) => this.summary(handle))
      .sort((a, b) => `${a.plugin}/${a.name}`.localeCompare(`${b.plugin}/${b.name}`));
  }

  /** The handle of a live collection, or `undefined` (never declared, or unmounted). */
  find(plugin: string, collection: string): PluginCollection | undefined {
    return this.live.get(`${plugin}/${collection}`);
  }

  /** What the public API serves of a collection: its manifest `api` when the user allowed it, else `none`. */
  apiLevel(plugin: string, collection: string): PluginDataApi {
    const handle = this.live.get(`${plugin}/${collection}`);
    const allowed = this.apiAllow.has("*") || this.apiAllow.has(`${plugin}/${collection}`);
    return handle === undefined || !allowed ? PluginDataApi.None : handle.manifest.api;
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
      access: manifest.api === PluginDataApi.ReadWrite ? "write" : "read",
    };
  }

  /** What a plugin declared and has live: its collections, and whether any has a file or a vector. */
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

  /** A person-initiated action asks once per plugin and action; no callback allows it (an unattended path never asks). */
  private async consentTo(plugin: string, action: ConsentAction, collection: string): Promise<void> {
    const key = `${plugin}/${action}`;
    if (this.consent === undefined || !needsAsk({ action, initiator: "person", alreadyGranted: this.granted.has(key) })) {
      return;
    }
    const duration = await this.consent({ plugin, action, collection });
    if (duration === null) {
      throw new SessionConflict(AiErrorCode.ApprovalDenied, `${action} was not allowed for ${plugin}`, { plugin, action });
    }
    if (duration !== AiApprovalDuration.Once) {
      this.granted.add(key);
    }
  }

  /** Deletes the blobs of dropped files that no record names and that are older than the grace period (the only deleter of plugin blobs). */
  async sweepFiles(options: { readonly graceSeconds?: number } = {}): Promise<number> {
    return await sweepFiles(this.files, () => this.open(), { graceSeconds: options.graceSeconds ?? this.graceSeconds });
  }

  /** The target a presign token names, or null when it is forged, malformed or expired (or for another tenant). */
  verifyPresign(token: string): PluginFileTarget | null {
    const target = this.files.verify(token);
    return target !== null && target.tenant === this.tenant ? target : null;
  }

  /** The vector port and drain of a collection whose manifest has a `vector` block; `ensure` reads or creates its state (a changed model starts a new generation). */
  private async vectorsOf(plugin: string, manifest: PluginCollectionManifest): Promise<{ port: PluginVectorPort; drain: VectorDrain }> {
    const spec = manifest.vector as NonNullable<PluginCollectionManifest["vector"]>;
    // the seam as it is at each use: the per-collection model, falling back to the global setting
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
        throw new SessionConflict(AiErrorCode.InvalidInput, `the stored schema version ${stored.schemaVersion} is newer than ${manifest.schema_version}`, {
          stored: stored.schemaVersion,
        });
      }
      let state: PluginDataLifecycle = stored === null ? { state: S.Declared, version: 0 } : lifecycleOf(stored);
      if (state.state === S.Removed) {
        state = step(state, { kind: E.Declare, version: manifest.schema_version });
      }
      if (state.state === S.Disabled) {
        state = step(state, { kind: E.Enable });
      }
      const base = { tenant, plugin, name: manifest.name, tier: manifest.tier, checksum };
      state = step(state, { kind: E.MigrationStarted, to_version: manifest.schema_version });
      const serving = stored?.schemaVersion ?? 0;
      try {
        if (stored?.tier === PluginDataTier.Table && manifest.tier !== PluginDataTier.Table) {
          throw new SessionConflict(AiErrorCode.InvalidInput, "a table collection cannot move back to the document tier", { tier: manifest.tier });
        }
        await uow.pluginData.recordMigration(newPluginMigration({ tenant, plugin, collection: manifest.name, version: manifest.schema_version, checksum }));
        if (manifest.tier === PluginDataTier.Table) {
          await this.migrateTable(uow, plugin, manifest, stored, serving);
        }
      } catch (error) {
        // the DDL and the ledger row of this attempt are undone as one: only the failed state is written, in a fresh unit
        await uow.rollback();
        const reason = error instanceof Error ? error.message : String(error);
        const failed = step(state, { kind: E.MigrationFailed, version: manifest.schema_version, reason });
        const again = await this.open();
        try {
          await again.pluginData.putCollection(
            newPluginCollection({ ...base, schemaVersion: serving, state: stateName(failed), checksum: stored?.checksum ?? checksum }),
          );
          await again.commit();
        } finally {
          await again[Symbol.asyncDispose]();
        }
        throw error;
      }
      state = step(state, { kind: E.MigrationSucceeded, version: manifest.schema_version });
      await uow.pluginData.putCollection(newPluginCollection({ ...base, schemaVersion: manifest.schema_version, state: stateName(state) }));
      await uow.commit();
    } catch (error) {
      await uow.rollback();
      throw error;
    } finally {
      await uow[Symbol.asyncDispose]();
    }
  }

  /**
   * The table tier of a declaration: the DDL runs when the ledger does not hold this version yet (the guard on SQLite), or when the
   * collection was removed (its table is gone). A collection that comes from the document tier moves its rows in the same unit.
   */
  private async migrateTable(uow: ISessionUnitOfWork, plugin: string, manifest: PluginCollectionManifest, stored: PluginCollectionRecord | null, serving: number): Promise<void> {
    const fresh = stored === null || stored.tier !== PluginDataTier.Table || stored.state === S.Removed;
    if (!fresh && serving >= manifest.schema_version) {
      return;
    }
    const table = uow.pluginTable({ plugin, manifest });
    const steps = (manifest.migrations ?? []).filter((m) => m.version > serving && m.version <= manifest.schema_version);
    await table.migrate(steps);
    if (stored !== null && stored.tier === PluginDataTier.Document && stored.state !== S.Removed) {
      await table.adopt(await uow.pluginData.takeRecords({ tenant: this.tenant, plugin, collection: manifest.name }));
    }
  }

  /** The plugin is unmounted or disabled: the state says so, the rows stay. A collection never declared is left alone. */
  async disable(plugin: string, collection: string): Promise<void> {
    this.live.delete(`${plugin}/${collection}`);
    await this.moveState(plugin, collection, (state) => step(state, { kind: E.Disable }));
  }

  /** The one way to remove data: state removing, every row hard-deleted, state removed. Returns how many rows went. */
  async purge(plugin: string, collection: string): Promise<number> {
    let removed = 0;
    await this.consentTo(plugin, "purge", collection);
    this.live.delete(`${plugin}/${collection}`);
    const tenant = this.tenant;
    const uow = await this.open();
    try {
      const stored = await uow.pluginData.getCollection(tenant, plugin, collection);
      if (stored === null || stored.state === S.Removed) {
        return 0;
      }
      const removing = step(lifecycleOf(stored), { kind: E.RemoveRequested });
      await uow.pluginData.putCollection({ ...stored, state: stateName(removing) });
      for (const sha256 of await uow.pluginData.referencedHashes({ tenant, plugin, collection })) {
        this.files.drop({ tenant, plugin, collection }, sha256);
      }
      removed = await uow.pluginData.purge({ tenant, plugin, collection });
      if (stored.tier === PluginDataTier.Table) {
        // the one explicit op that drops a table; the manifest is not needed to name it
        const table = uow.pluginTable({ plugin, manifest: { name: collection } as PluginCollectionManifest });
        removed = await table.purge({ tenant, plugin, collection });
        await table.dropTable();
      }
      await new PluginVectorPort({ plugin, collection, from: "", open: () => this.open(), tenant: () => tenant, embedder: () => null }).purge(uow);
      const done = step(removing, { kind: E.RemoveCompleted });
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

/** What a dependent gets from `ctx.data` (the kernel types the service as the minimal `IDataService`). */
export function dataOf(ctx: Context): DataService {
  return ctx.data as DataService;
}
