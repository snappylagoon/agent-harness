import { createHash } from "node:crypto";

import {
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

/** Plain data only (docs/BUNDLE_CONTRACT.md): the default ceilings of a collection whose manifest sets none. */
export interface IDataOptions {
  readonly maxRows?: number;
  readonly maxBytes?: number;
  /** Writes per plugin in any minute. */
  readonly ratePerMinute?: number;
  /**
   * The collections the public API may serve (the user's switch, default none): `<plugin>/<collection>` entries, or `*` for every
   * collection that asks for it. A collection is on the API only when its manifest `api` is `read` or `read_write` AND it is allowed here.
   */
  readonly apiAllow?: readonly string[];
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
}

const DEFAULT_TENANT = "default";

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
  /** The live collections by `<plugin>/<collection>`: a declaration adds one, an unmount or a purge removes it. */
  private readonly live = new Map<string, PluginCollection>();
  private readonly apiAllow: ReadonlySet<string>;

  constructor(
    ctx: Context,
    options: IDataOptions,
  ) {
    super(ctx, "data");
    this.apiAllow = new Set(options.apiAllow ?? []);
    const clock = liveClock(ctx);
    this.rate = new WriteRate(() => clock.now(), options.ratePerMinute);
    this.defaults = {
      ...(options.maxRows === undefined ? {} : { maxRows: options.maxRows }),
      ...(options.maxBytes === undefined ? {} : { maxBytes: options.maxBytes }),
    };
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
   * ledger then says `failed` and the previous version stays served), and refuses the table tier until step p6.
   */
  async collection(plugin: string, raw: unknown): Promise<PluginCollection> {
    const parsed = parsePluginCollection(raw, plugin);
    if (!parsed.ok) {
      const text = parsed.errors.map((e) => `${e.path === "" ? "(manifest)" : e.path}: ${e.message}`).join("; ");
      throw new SessionConflict(AiErrorCode.InvalidInput, `invalid collection manifest: ${text}`, { errors: parsed.errors });
    }
    const manifest = parsed.manifest;
    if (manifest.tier === PluginDataTier.Table) {
      throw new SessionConflict(AiErrorCode.InvalidInput, "the table tier is not served yet (plan step p6): declare the document tier", { tier: manifest.tier });
    }
    await this.declare(plugin, manifest);
    const deps = {
      open: () => this.open(),
      tenant: () => this.tenant,
      validator: this.validator,
      limits: effectiveLimits(manifest.limits, this.defaults),
      rate: this.rate,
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
    };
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
        await uow.pluginData.recordMigration(newPluginMigration({ tenant, plugin, collection: manifest.name, version: manifest.schema_version, checksum }));
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        const failed = step(state, { kind: E.MigrationFailed, version: manifest.schema_version, reason });
        await uow.pluginData.putCollection(
          newPluginCollection({ ...base, schemaVersion: serving, state: stateName(failed), checksum: stored?.checksum ?? checksum }),
        );
        await uow.commit();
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

  /** The plugin is unmounted or disabled: the state says so, the rows stay. A collection never declared is left alone. */
  async disable(plugin: string, collection: string): Promise<void> {
    this.live.delete(`${plugin}/${collection}`);
    await this.moveState(plugin, collection, (state) => step(state, { kind: E.Disable }));
  }

  /** The one way to remove data: state removing, every row hard-deleted, state removed. Returns how many rows went. */
  async purge(plugin: string, collection: string): Promise<number> {
    let removed = 0;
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
      removed = await uow.pluginData.purge({ tenant, plugin, collection });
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
