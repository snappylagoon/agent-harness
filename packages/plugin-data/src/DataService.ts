import { createHash } from "node:crypto";

import {
  AiErrorCode,
  PluginDataEventKind as E,
  PluginDataState as S,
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
}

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

  constructor(
    ctx: Context,
    options: IDataOptions,
  ) {
    super(ctx, "data");
    const clock = liveClock(ctx);
    this.rate = new WriteRate(() => clock.now(), options.ratePerMinute);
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
    return new PluginCollection(plugin, manifest, deps);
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
    await this.moveState(plugin, collection, (state) => step(state, { kind: E.Disable }));
  }

  /** The one way to remove data: state removing, every row hard-deleted, state removed. Returns how many rows went. */
  async purge(plugin: string, collection: string): Promise<number> {
    let removed = 0;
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
