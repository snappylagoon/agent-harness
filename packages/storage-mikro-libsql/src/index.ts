/** `storage-mikro-libsql`: the `mikro` ORM adapter over libSQL (`@mikro-orm/libsql`), the default. Loaded by `openStorage` by name. */

import type { IStorageAdapter, IStorage, StorageOptions } from "@agent-harness/storage/Storage";
import { open } from "./Storage";

export const adapter: IStorageAdapter = {
  databases: ["libsql"],
  async open(url: string, options: StorageOptions): Promise<IStorage> {
    return await open(url, options);
  },
};
