import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const WorkerId = { Extractor: "extractor", Grep: "grep", StallWatchdog: "stall_watchdog", CommandsHook: "commands_hook" } as const;
export type WorkerId = (typeof WorkerId)[keyof typeof WorkerId];

export type WorkerEntry = {
  readonly id: WorkerId;
  readonly source: string;
  readonly bundled: string;
  readonly sibling: string;
};

export const WORKERS: readonly WorkerEntry[] = [
  { id: WorkerId.Extractor, source: "packages/plugin-extractors/src/Worker.ts", bundled: "Worker", sibling: "ExtractWorker.ts" },
  { id: WorkerId.Grep, source: "packages/sessions/src/search/GrepWorker.ts", bundled: "GrepWorker", sibling: "GrepWorker.ts" },
  { id: WorkerId.StallWatchdog, source: "packages/core/src/StallWatchdogWorker.ts", bundled: "StallWatchdogWorker", sibling: "StallWatchdogWorker.ts" },
  /** Not a Worker: a program Claude Code starts as a PreToolUse hook (`bun CommandsHook.js <rules>`). Shipped beside the engine like a worker. */
  { id: WorkerId.CommandsHook, source: "packages/agent/src/tools/CommandsHook.ts", bundled: "CommandsHook", sibling: "CommandsHook.ts" },
];

export const workerEnvName = (id: WorkerId): string => `AGENT_HARNESS_WORKER_${id.toUpperCase()}`;

export class WorkerMissingError extends Error {
  constructor(readonly id: WorkerId, message: string) {
    super(message);
    this.name = "WorkerMissingError";
  }
}

const entryOf = (id: WorkerId): WorkerEntry => WORKERS.find((entry) => entry.id === id)!;

export const isEmbeddedUrl = (url: string): boolean => /[$]bunfs|~BUN|%7EBUN/i.test(url);

export function findWorker(id: WorkerId, from: string, env: Readonly<Record<string, string | undefined>> = process.env): string | null {
  const entry = entryOf(id);
  const override = env[workerEnvName(id)];
  if (override !== undefined && override !== "") {
    const path = override.startsWith("file:") ? fileURLToPath(override) : override;
    if (!existsSync(path)) {
      throw new WorkerMissingError(id, `the ${id} worker file ${path} does not exist (set by ${workerEnvName(id)})`);
    }
    return pathToFileURL(path).href;
  }
  if (isEmbeddedUrl(from)) {
    return new URL(`./${entry.bundled}.ts`, from).href;
  }
  if (!from.startsWith("file:")) {
    return null;
  }
  const dir = dirname(fileURLToPath(from));
  for (const name of [`${entry.bundled}.js`, entry.sibling]) {
    if (existsSync(join(dir, name))) {
      return pathToFileURL(join(dir, name)).href;
    }
  }
  return null;
}

export function workerUrl(id: WorkerId, from: string): string {
  const found = findWorker(id, from);
  if (found === null) {
    const entry = entryOf(id);
    throw new WorkerMissingError(
      id,
      `the ${id} worker file (${entry.bundled}.js or ${entry.sibling}) was not found beside ${from}: the build did not ship it (build with --registered-workers, docs/BUNDLE_CONTRACT.md) or set ${workerEnvName(id)}`,
    );
  }
  return found;
}
