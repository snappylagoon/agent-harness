/** `storage-mikro-postgres`: the `mikro` ORM adapter over PostgreSQL (`@mikro-orm/postgresql`). Loaded by `openStorage` by name. */

import type { IStorageAdapter, IStorage, StorageOptions } from "@agent-harness/storage/Storage";
import { open } from "./Storage";

export const adapter: IStorageAdapter = {
  databases: ["postgres"],
  async open(url: string, options: StorageOptions): Promise<IStorage> {
    return await open(url, options);
  },
};
