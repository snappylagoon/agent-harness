
import type { IStorageAdapter, IStorage, StorageOptions } from "@agent-harness/storage";
import { open } from "./Storage";

export const adapter: IStorageAdapter = {
  databases: ["postgres"],
  async open(url: string, options: StorageOptions): Promise<IStorage> {
    return await open(url, options);
  },
};
