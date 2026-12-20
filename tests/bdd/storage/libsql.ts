import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export type Provisioned = { readonly url: string; readonly stop?: () => Promise<void> };

export async function provisionFile(): Promise<Provisioned> {
  const dir = mkdtempSync(join(tmpdir(), "storage-libsql-"));
  return {
    url: `libsql:${join(dir, "store.db").replaceAll("\\", "/")}`,
    stop: async () => {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    },
  };
}

export async function provision(): Promise<Provisioned> {
  return await provisionFile();
}
