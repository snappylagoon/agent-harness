import { Service, definePlugin, liveClock, modulesOf } from "@agent-harness/kernel";
import type { Context, IStorageService } from "@agent-harness/kernel";

import { openStorage } from "@agent-harness/storage/Storage";
import type { IStorage, StorageCapabilities } from "@agent-harness/storage/Storage";
import type { ISessionUnitOfWork } from "@agent-harness/sessions/repositories/UnitOfWork";

export interface IStorageOptions {
  /** The database URL (`libsql:./x.db`, `sqlite:...`, `postgres://...`): the scheme picks the driver (MikroORM over it). */
  readonly url: string;
  /** Create the tables on mount (safe to repeat). Default true. */
  readonly createSchema?: boolean;
  /** Open a database whose schema version is newer than this build's. Default: `AGENT_HARNESS_ALLOW_DOWNGRADE=1` (set by the API program's `--allow-downgrade`). */
  readonly allowDowngrade?: boolean;
}

/**
 * The `storage` seam: a thin face over whatever `openStorage` returns, through its public interface only (`IStorage`).
 * `storage` is the open store itself for anything beyond these.
 */
export class StorageService extends Service implements IStorageService {
  constructor(
    ctx: Context,
    readonly storage: IStorage,
  ) {
    super(ctx, "storage");
  }

  get kind(): string {
    return `${this.storage.orm}-${this.storage.database}`;
  }

  get capabilities(): StorageCapabilities {
    return this.storage.capabilities;
  }

  unitOfWork(label?: string): Promise<ISessionUnitOfWork> {
    return this.storage.unitOfWork(label);
  }

  readOnlyUnit(label?: string): Promise<ISessionUnitOfWork> {
    return this.storage.readOnlyUnit?.(label) ?? this.unitOfWork(label);
  }
}

/** What a dependent gets from `ctx.storage` (the kernel types the seam as the minimal `IStorageService`). */
export function storageOf(ctx: Context): StorageService {
  return ctx.storage as StorageService;
}

/** Plugin `storage`: opens the store named by its options, provides the seam, closes the store when unmounted or swapped. */
export default definePlugin<IStorageOptions>({
  name: "storage",
  capabilities: [],
  async apply(ctx, options) {
    // the clock is read at each use, so a swapped clock plugin is followed without reopening the store
    const storage = await openStorage(options.url, {
      clock: liveClock(ctx),
      modules: modulesOf(ctx),
      allowDowngrade: options.allowDowngrade ?? process.env["AGENT_HARNESS_ALLOW_DOWNGRADE"] === "1",
    });
    ctx.effect(() => () => storage.close());
    if (options.createSchema !== false) {
      await storage.createSchema();
    }
    new StorageService(ctx, storage);
  },
});
