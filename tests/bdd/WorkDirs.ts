import { readdirSync, rmSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

export const WORK_PREFIX = ".work-";

export const WORK_MAX_AGE_MS = 24 * 60 * 60 * 1000;

const NAME = /^\.work-(\d+)-[a-z0-9]+$/;

export function sweepDecision(name: string, pidAlive: (pid: number) => boolean, ageMs: number): "delete" | "keep" {
  const match = NAME.exec(name);
  if (match === null) {
    return "keep";
  }
  return ageMs > WORK_MAX_AGE_MS || !pidAlive(Number(match[1])) ? "delete" : "keep";
}

export function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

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
      }
    }
  }
  return removed;
}

const swept = new Set<string>();

export function newWorkDir(parent: string): string {
  if (!swept.has(parent)) {
    swept.add(parent);
    sweepStaleWorkDirs(parent);
  }
  return resolve(parent, `${WORK_PREFIX}${process.pid}-${Math.random().toString(36).slice(2, 8)}`).replaceAll("\\", "/");
}
