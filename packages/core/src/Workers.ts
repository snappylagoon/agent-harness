// The worker registry: every `Worker` the host starts is listed here, once. The build scripts ship each entry beside the program's entry
// (`BuildSidecar.ts --registered-workers`), and the runtime finds it with `workerUrl(id, import.meta.url)`. Never write
// `new Worker(new URL("./X.ts", import.meta.url))`: in a bundle that URL is the executable or the bundle, not the source folder
// (docs/BUNDLE_CONTRACT.md, docs/COMPILED_BUILD.md).
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const WorkerId = { Extractor: "extractor", Grep: "grep" } as const;
export type WorkerId = (typeof WorkerId)[keyof typeof WorkerId];

export type WorkerEntry = {
  readonly id: WorkerId;
  /** The worker's entry file, from the repository root: what the build scripts pass as an extra entry. */
  readonly source: string;
  /** The file name (without extension) the entry gets beside the program's entry in a bundle. */
  readonly bundled: string;
  /** The file beside the calling module that serves the worker when nothing is bundled (a source checkout). */
  readonly sibling: string;
};

/** The one table. A new worker is a new row here; a `new Worker(` anywhere else fails `tests/guards/BundleGuards.test.ts`. */
export const WORKERS: readonly WorkerEntry[] = [
  { id: WorkerId.Extractor, source: "packages/plugin-extractors/src/Worker.ts", bundled: "Worker", sibling: "ExtractWorker.ts" },
  { id: WorkerId.Grep, source: "packages/sessions/src/search/GrepWorker.ts", bundled: "GrepWorker", sibling: "GrepWorker.ts" },
];

/** The environment variable that overrides where a worker is: `AGENT_HARNESS_WORKER_GREP`, `AGENT_HARNESS_WORKER_EXTRACTOR`. */
export const workerEnvName = (id: WorkerId): string => `AGENT_HARNESS_WORKER_${id.toUpperCase()}`;

/** A worker file is not where it must be. The message names the file, the id and the override. */
export class WorkerMissingError extends Error {
  constructor(readonly id: WorkerId, message: string) {
    super(message);
    this.name = "WorkerMissingError";
  }
}

const entryOf = (id: WorkerId): WorkerEntry => WORKERS.find((entry) => entry.id === id)!;

/** True for the URL of a module inside a `bun build --compile` executable. */
export const isEmbeddedUrl = (url: string): boolean => /[$]bunfs|~BUN|%7EBUN/i.test(url);

/**
 * Where worker `id` is, or `null` when no place is known (a program that did not ship it). In order: the environment override
 * (must exist); inside a compiled executable, `<Name>.ts` beside it; beside the calling module, `<Name>.js` (a script bundle), then
 * the registered sibling source (a checkout). `from` is the caller's `import.meta.url`.
 */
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

/** `findWorker`, or a `WorkerMissingError` that names the file, where it looked and how to fix it. */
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
