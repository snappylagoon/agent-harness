import { readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";

import { spillFolderOf } from "@agent-harness/agent";

/** How long the whole output of a cut `bash` command is kept (`<toolOutputDir>/<session>/`): older files go at the start of the host. */
export const TOOL_OUTPUT_KEEP_MS = 7 * 24 * 60 * 60 * 1000;

/** Delete the spill files of `dir` last written before `now - keepMs`, and the session folders that are left empty. Never throws: a file in use stays for the next start. */
export function sweepToolOutput(dir: string, now: number = Date.now(), keepMs: number = TOOL_OUTPUT_KEEP_MS): number {
  let removed = 0;
  try {
    for (const session of readdirSync(dir, { withFileTypes: true })) {
      if (!session.isDirectory()) {
        continue;
      }
      const folder = join(dir, session.name);
      for (const file of readdirSync(folder)) {
        try {
          if (now - statSync(join(folder, file)).mtimeMs > keepMs) {
            rmSync(join(folder, file), { force: true });
            removed += 1;
          }
        } catch {
          // gone or in use
        }
      }
      if (readdirSync(folder).length === 0) {
        rmSync(folder, { recursive: true, force: true });
      }
    }
  } catch {
    // no folder yet: nothing to sweep
  }
  return removed;
}

/** Delete a session's spill folder (with the session). */
export function removeSessionToolOutput(dir: string, sessionId: string): void {
  rmSync(join(dir, spillFolderOf(sessionId)), { recursive: true, force: true });
}
