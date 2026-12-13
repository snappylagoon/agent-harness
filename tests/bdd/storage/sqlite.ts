import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * A store to run the conformance scenarios against, for one backend. Every backend has a file `tests/bdd/storage/<name>.ts`
 * exporting `provision()`: it makes a fresh, empty store reachable by URL and says how to stop it. The scenarios call it once per
 * scenario, so nothing carries over between them.
 */
export type Provisioned = { readonly url: string; readonly stop?: () => Promise<void> };

export async function provision(): Promise<Provisioned> {
  const dir = mkdtempSync(join(tmpdir(), "storage-sqlite-"));
  return {
    url: `sqlite:${join(dir, "store.sqlite").replaceAll("\\", "/")}`,
    stop: async () => {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    },
  };
}
