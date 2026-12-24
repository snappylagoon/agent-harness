import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import { join } from "node:path";

export const REPO_SIZE_SMALL = 1000;
export const REPO_SIZE_LARGE = 20000;
export const REPO_FIXTURE_PREFIX = "agent-harness-stress-repo-";
export const FILES_PER_FOLDER = 100;
export const GIT_TIMEOUT_MS = 120_000;
const FOLDERS_PER_GROUP = 10;
const AUTHOR_NAME = "Stress Fixture";
const AUTHOR_EMAIL = "stress@example.invalid";
const AUTHOR_DATE = "2026-01-01T12:00:00Z";

/** The two repository sizes of the stress plan: a small repo and a large one. */
export function repoFixtureSizes(): readonly number[] {
  return [REPO_SIZE_SMALL, REPO_SIZE_LARGE];
}

export type RepoFixtureOptions = {
  readonly files: number;
  /** The parent folder; default the OS temp folder. */
  readonly dir?: string;
  readonly prefix?: string;
  readonly timeoutMs?: number;
  readonly log?: (line: string) => void;
};

export type RepoFixture = {
  readonly path: string;
  readonly files: number;
  dispose(): Promise<void>;
};

/** The relative path of file number `index`: nested folders, about 100 files each. */
export function fixtureFilePath(index: number): string {
  const folder = Math.floor(index / FILES_PER_FOLDER);
  const group = Math.floor(folder / FOLDERS_PER_GROUP);
  return `group-${group}/folder-${folder}/file-${index}.txt`;
}

async function git(cwd: string, args: readonly string[], timeoutMs: number, log: (line: string) => void): Promise<void> {
  const started = performance.now();
  const full = ["git", "-c", `user.name=${AUTHOR_NAME}`, "-c", `user.email=${AUTHOR_EMAIL}`, "-c", "core.autocrlf=false", "-c", "commit.gpgsign=false", ...args];
  const child = Bun.spawn(full, {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, GIT_AUTHOR_DATE: AUTHOR_DATE, GIT_COMMITTER_DATE: AUTHOR_DATE, GIT_CONFIG_NOSYSTEM: "1" },
  });
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    child.kill();
  }, timeoutMs);
  try {
    const [stderr] = await Promise.all([new Response(child.stderr).text(), new Response(child.stdout).text()]);
    const code = await child.exited;
    if (timedOut) throw new Error(`STALE: git ${args[0]} in ${cwd} after ${timeoutMs} ms`);
    if (code !== 0) throw new Error(`git ${args.join(" ")} failed (${code}): ${stderr.trim()}`);
    log(`fixture: git ${args[0]} ok in ${((performance.now() - started) / 1000).toFixed(1)}s`);
  } finally {
    clearTimeout(timer);
  }
}

function removeTree(dir: string): void {
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}

/** Creates a git repo with exactly `files` small tracked files in nested folders and one commit. */
export async function makeRepoFixture(options: RepoFixtureOptions): Promise<RepoFixture> {
  const log = options.log ?? ((): void => undefined);
  const timeoutMs = options.timeoutMs ?? GIT_TIMEOUT_MS;
  const path = mkdtempSync(join(options.dir ?? os.tmpdir(), options.prefix ?? REPO_FIXTURE_PREFIX));
  try {
    const made = new Set<string>();
    for (let index = 0; index < options.files; index += 1) {
      const relative = fixtureFilePath(index);
      const folder = relative.slice(0, relative.lastIndexOf("/"));
      if (!made.has(folder)) {
        mkdirSync(join(path, folder), { recursive: true });
        made.add(folder);
      }
      writeFileSync(join(path, relative), `fixture file ${index}\n`);
    }
    log(`fixture: wrote ${options.files} files in ${made.size} folders`);
    await git(path, ["init", "-q", "-b", "main"], timeoutMs, log);
    await git(path, ["add", "-A"], timeoutMs, log);
    await git(path, ["commit", "-q", "--allow-empty", "-m", "fixture"], timeoutMs, log);
  } catch (error) {
    removeTree(path);
    throw error;
  }
  let disposed: Promise<void> | undefined;
  return {
    path,
    files: options.files,
    dispose: () => (disposed ??= Promise.resolve().then(() => removeTree(path))),
  };
}
