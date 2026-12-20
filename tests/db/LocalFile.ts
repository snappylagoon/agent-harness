import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export async function withLocalFile<T>(name: string, work: (file: string) => Promise<T>): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), name));
  try {
    return await work(join(dir, "test.db"));
  } finally {
    for (let attempt = 0; ; attempt += 1) {
      Bun.gc(true);
      try {
        rmSync(dir, { recursive: true, force: true });
        break;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EBUSY" || attempt >= 5) throw error;
        await Bun.sleep(25);
      }
    }
  }
}
