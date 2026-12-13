import { rmSync } from "node:fs";

const RETRYABLE = new Set(["EBUSY", "EPERM", "ENOTEMPTY"]);

/**
 * Removes a scenario's scratch folder. On Windows a libSQL file stays open for a moment after `close()` (EBUSY): the removal is
 * retried for a bounded time, and a folder that is still locked at the end is left to `bun run clean:work`, not failed on.
 */
export async function removeWorkDir(dir: string, attempts = 20, delayMs = 250): Promise<void> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      rmSync(dir, { recursive: true, force: true });
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? "";
      if (!RETRYABLE.has(code)) {
        throw error;
      }
      if (attempt >= attempts) {
        return;
      }
      await new Promise((done) => setTimeout(done, delayMs));
    }
  }
}
