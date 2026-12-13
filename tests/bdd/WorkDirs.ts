import { readdirSync, rmSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

/** The scratch folders of the scenarios that need real files inside the repository: `.work-<pid>-<random>` (ignored by git). */
export const WORK_PREFIX = ".work-";

/** A folder this old is stale whatever its process id says (the id may have been reused). */
export const WORK_MAX_AGE_MS = 24 * 60 * 60 * 1000;

const NAME = /^\.work-(\d+)-[a-z0-9]+$/;

/** What to do with a scratch folder at the start of a run: delete it when its process is gone or it is over a day old, keep every other. */
export function sweepDecision(name: string, pidAlive: (pid: number) => boolean, ageMs: number): "delete" | "keep" {
  const match = NAME.exec(name);
  if (match === null) {
    return "keep";
  }
  return ageMs > WORK_MAX_AGE_MS || !pidAlive(Number(match[1])) ? "delete" : "keep";
}

/** Whether a process with this id exists (signal 0 only tests; EPERM means it exists but is not ours). */
export function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Removes the stale scratch folders directly under `parent`; a folder that cannot be removed (a handle still open) is tried once more, then left, never thrown on. */
export function sweepStaleWorkDirs(parent: string, now = Date.now(), alive = processAlive): number {
  let removed = 0;
  let names: string[];
  try {
    names = readdirSync(parent);
  } catch {
    return 0;
  }
  for (const name of names) {
    const path = join(parent, name);
    let ageMs: number;
    try {
      ageMs = now - statSync(path).mtimeMs;
    } catch {
      continue;
    }
    if (sweepDecision(name, alive, ageMs) === "keep") {
      continue;
    }
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        rmSync(path, { recursive: true, force: true });
        removed += 1;
        break;
      } catch {
        // locked for now (Windows keeps a closed database file open for a moment): once more, then `bun run clean:work`
      }
    }
  }
  return removed;
}

const swept = new Set<string>();

/** A new scratch folder path under `parent` (a folder of the tests); the first call per process for a parent sweeps its stale folders. */
export function newWorkDir(parent: string): string {
  if (!swept.has(parent)) {
    swept.add(parent);
    sweepStaleWorkDirs(parent);
  }
  return resolve(parent, `${WORK_PREFIX}${process.pid}-${Math.random().toString(36).slice(2, 8)}`).replaceAll("\\", "/");
}
