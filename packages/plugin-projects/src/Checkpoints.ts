import { randomBytes } from "node:crypto";
import { rmSync } from "node:fs";
import { join, resolve } from "node:path";

import { GitError, INHERITED_GIT_VARIABLES } from "./Git";
import { runGitAsync, type GitRunnerLike } from "./GitAsync";

export const CHECKPOINT_REF_PREFIX = "refs/agha/checkpoints";

const COMMIT_SUBJECT = "agha checkpoint";
const COMMIT_CONFIG = ["-c", "user.name=agha", "-c", "user.email=agha@localhost", "-c", "commit.gpgsign=false"];

export interface ICheckpoint {
  readonly n: number;
  readonly turnId: string;
  readonly ref: string;
  readonly commit: string;
}

export interface ITakenCheckpoint extends ICheckpoint {
  readonly created: boolean;
}

export type CheckpointFileStatus = "added" | "modified" | "deleted" | "other";

export interface ICheckpointFile {
  readonly path: string;
  readonly status: CheckpointFileStatus;
  readonly added: number;
  readonly removed: number;
}

export interface ICheckpointDiff {
  readonly files: readonly ICheckpointFile[];
  readonly patch: string;
}

interface IBase {
  readonly repo: string;
  readonly run?: GitRunnerLike;
}

export function encodeRefPart(id: string): string {
  if (id === "") throw new Error("checkpoint id must not be empty");
  let out = "";
  for (const byte of new TextEncoder().encode(id)) {
    const char = String.fromCharCode(byte);
    out += /[A-Za-z0-9_-]/.test(char) ? char : `%${byte.toString(16).toUpperCase().padStart(2, "0")}`;
  }
  return out;
}

export function checkpointRef(sessionId: string, n: number): string {
  return `${CHECKPOINT_REF_PREFIX}/${encodeRefPart(sessionId)}/${n}`;
}

const sessionPrefix = (sessionId: string): string => `${CHECKPOINT_REF_PREFIX}/${encodeRefPart(sessionId)}/`;

export async function listCheckpoints(options: IBase & { readonly sessionId: string }): Promise<ICheckpoint[]> {
  const run = options.run ?? runGitAsync;
  const prefix = sessionPrefix(options.sessionId);
  const out = await run(["for-each-ref", "--format=%(refname)%09%(objectname)%09%(contents:subject)", prefix], options.repo);
  const subjectStart = `${COMMIT_SUBJECT} ${encodeRefPart(options.sessionId)} `;
  const found: ICheckpoint[] = [];
  for (const line of out.split(/\r?\n/)) {
    if (line === "") continue;
    const [ref = "", commit = "", subject = ""] = line.split("\t");
    const n = Number(ref.slice(prefix.length));
    if (!Number.isInteger(n) || n < 1 || !subject.startsWith(subjectStart)) continue;
    found.push({ n, turnId: decodeURIComponent(subject.slice(subjectStart.length)), ref, commit });
  }
  return found.sort((a, b) => a.n - b.n);
}

/** `git add -A` walks the whole work tree, so it gets a longer limit than the other calls. */
export const CHECKPOINT_ADD_TIMEOUT_MS = 60_000;

type Capture = IBase & { readonly sessionId: string; readonly turnId: string };

// Serialize captures before taking any Git slots. A timed-out scan opens a
// one-minute cooldown for this checkout, including captures already waiting.
const captures = new Map<string, Promise<void>>();
const cooling = new Set<string>();

export async function takeCheckpoint(options: Capture): Promise<ITakenCheckpoint> {
  const path = resolve(options.repo);
  const key = process.platform === "win32" ? path.toLowerCase() : path;
  const previous = captures.get(key);
  const result = (async () => {
    await previous;
    if (cooling.has(key)) throw new GitError("checkpoint paused after a timed-out scan", ["add", "-A"]);
    try {
      return await capture(options);
    } catch (error) {
      if (error instanceof GitError && error.timedOut && error.args[0] === "add") {
        cooling.add(key);
        setTimeout(() => cooling.delete(key), CHECKPOINT_ADD_TIMEOUT_MS).unref();
      }
      throw error;
    }
  })();
  const release = () => {
    if (captures.get(key) === tail) captures.delete(key);
  };
  const tail = result.then(release, release);
  captures.set(key, tail);
  return await result;
}

async function capture(options: Capture): Promise<ITakenCheckpoint> {
  const run = options.run ?? runGitAsync;
  const { repo, sessionId, turnId } = options;
  const session = encodeRefPart(sessionId);
  const turn = encodeRefPart(turnId);
  const existing = await listCheckpoints({ repo, sessionId, run });
  const same = existing.find((entry) => entry.turnId === turnId);
  if (same !== undefined) return { ...same, created: false };

  const common = resolve(repo, await run(["rev-parse", "--git-common-dir"], repo));
  const indexFile = join(common, `agha-checkpoint-${randomBytes(6).toString("hex")}.index`);
  const environment = { ...process.env } as Record<string, string>;
  for (const name of INHERITED_GIT_VARIABLES) delete environment[name];
  environment.GIT_INDEX_FILE = indexFile;
  // Only the unique private index changes. Share the checkout with readers,
  // still exclude checkout writes, and publish the ref exclusively below.
  const inTemp = async (args: readonly string[], timeoutMs?: number): Promise<string> =>
    await run(args, repo, { environment, readOnly: true, ...(timeoutMs === undefined ? {} : { timeoutMs }) });
  try {
    let head: string | null = null;
    try {
      head = await run(["rev-parse", "--verify", "-q", "HEAD^{commit}"], repo);
    } catch {
      head = null;
    }
    if (head !== null) await inTemp(["read-tree", "HEAD"]);
    await inTemp(["add", "-A"], CHECKPOINT_ADD_TIMEOUT_MS);
    const tree = await inTemp(["write-tree"]);
    const commit = await run(
      [...COMMIT_CONFIG, "commit-tree", tree, ...(head === null ? [] : ["-p", head]), "-m", `${COMMIT_SUBJECT} ${session} ${turn}`],
      repo,
    );
    const n = (existing.at(-1)?.n ?? 0) + 1;
    const ref = checkpointRef(sessionId, n);
    await run(["update-ref", ref, commit, ""], repo);
    return { n, turnId, ref, commit, created: true };
  } finally {
    rmSync(indexFile, { force: true });
    rmSync(`${indexFile}.lock`, { force: true });
  }
}

const STATUS: Record<string, CheckpointFileStatus> = { A: "added", M: "modified", D: "deleted" };

const DIFF_BASE = ["-c", "core.quotePath=false", "diff", "--no-renames", "--no-color", "--no-ext-diff"];

type DiffRange = IBase & { readonly from: string; readonly to: string; readonly path?: string };
const rangeOf = (options: DiffRange): string[] => [options.from, options.to, "--", ...(options.path === undefined ? [] : [options.path])];

/** diff-tree accepts one explicit commit and parent per line. A clean range emits no records. */
export async function checkpointStats(options: IBase, ranges: readonly { from: string; to: string }[]): Promise<Map<string, ICheckpointFile[]>> {
  const result = new Map<string, ICheckpointFile[]>();
  const run = options.run ?? runGitAsync;
  const stdin = ranges.map(({ from, to }) => to + " " + from + "\n").join("");
  const raw = await run(["diff-tree", "--stdin", "-r", "--raw", "--numstat", "-z", "--no-renames", "--no-ext-diff", "--no-color"], options.repo, { stdin, raw: true });
  const statuses = new Map<string, CheckpointFileStatus>();
  let files: ICheckpointFile[] | undefined;
  const parts = raw.split("\0");
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]!;
    if (part === "") continue;
    if (part.startsWith(":")) {
      statuses.set(parts[++i]!, STATUS[part.slice(-1)] ?? "other");
    } else if (part.includes("\t")) {
      const [added, removed, ...rest] = part.split("\t");
      const path = rest.join("\t");
      if (!files) throw new Error("Missing checkpoint commit");
      files.push({ path, status: statuses.get(path) ?? "other", added: Number(added) || 0, removed: Number(removed) || 0 });
    } else {
      statuses.clear();
      files = [];
      result.set(part, files);
    }
  }
  return result;
}

/** The changed files with their counts, without the patch text: a list of turns needs no more. */
export async function checkpointStat(options: DiffRange): Promise<readonly ICheckpointFile[]> {
  const run = options.run ?? runGitAsync;
  const range = rangeOf(options);
  const [named, counted] = await Promise.all([
    run([...DIFF_BASE, "--name-status", "-z", ...range], options.repo),
    run([...DIFF_BASE, "--numstat", "-z", ...range], options.repo),
  ]);
  const statuses = new Map<string, CheckpointFileStatus>();
  const names = named.split("\0").filter((part) => part !== "");
  for (let i = 0; i + 1 < names.length; i += 2) statuses.set(names[i + 1] ?? "", STATUS[names[i] ?? ""] ?? "other");
  const files: ICheckpointFile[] = [];
  for (const entry of counted.split("\0")) {
    const [added = "", removed = "", ...rest] = entry.split("\t");
    const path = rest.join("\t");
    if (path === "") continue;
    files.push({ path, status: statuses.get(path) ?? "other", added: Number(added) || 0, removed: Number(removed) || 0 });
  }
  return files;
}

export async function checkpointDiff(options: DiffRange): Promise<ICheckpointDiff> {
  const run = options.run ?? runGitAsync;
  const [files, patch] = await Promise.all([checkpointStat(options), run([...DIFF_BASE, ...rangeOf(options)], options.repo)]);
  return { files, patch };
}

export async function removeCheckpoints(options: IBase & { readonly sessionId: string }): Promise<number> {
  const run = options.run ?? runGitAsync;
  const all = await listCheckpoints(options);
  for (const entry of all) await run(["update-ref", "-d", entry.ref], options.repo);
  return all.length;
}
