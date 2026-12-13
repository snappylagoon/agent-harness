/** `storage-mikro-sqlite`: the `mikro` ORM adapter over SQLite (`@mikro-orm/sqlite`). Loaded by `openStorage` by name. */

import type { IStorageAdapter, IStorage, StorageOptions } from "@agent-harness/storage/Storage";
import { open } from "./Storage";

export const adapter: IStorageAdapter = {
  databases: ["sqlite"],
  async open(url: string, options: StorageOptions): Promise<IStorage> {
    return await open(url, options);
  },
};
