import { Service, definePlugin, liveClock, modulesOf } from "@agent-harness/kernel";
import type { Context, IStorageService } from "@agent-harness/kernel";

import { openStorage } from "@agent-harness/storage/Storage";
import type { IStorage, StorageCapabilities } from "@agent-harness/storage/Storage";
import type { ISessionUnitOfWork } from "@agent-harness/sessions/repositories/UnitOfWork";

export interface IStorageOptions {
  readonly url: string;
  readonly createSchema?: boolean;
  readonly allowDowngrade?: boolean;
}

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

export function storageOf(ctx: Context): StorageService {
  return ctx.storage as StorageService;
}

export default definePlugin<IStorageOptions>({
  name: "storage",
  capabilities: [],
  async apply(ctx, options) {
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
