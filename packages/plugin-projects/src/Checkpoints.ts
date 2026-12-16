import { randomBytes } from "node:crypto";
import { rmSync } from "node:fs";
import { join, resolve } from "node:path";

import { runGit, type GitRunner } from "./Git";

/** The hidden ref namespace of the turn checkpoints: `<prefix>/<session>/<n>`. */
export const CHECKPOINT_REF_PREFIX = "refs/agha/checkpoints";

const COMMIT_SUBJECT = "agha checkpoint";
const COMMIT_CONFIG = ["-c", "user.name=agha", "-c", "user.email=agha@localhost", "-c", "commit.gpgsign=false"];

export interface ICheckpoint {
  /** The number of the checkpoint inside its session, from 1. */
  readonly n: number;
  /** The turn id as given to `takeCheckpoint`. */
  readonly turnId: string;
  readonly ref: string;
  readonly commit: string;
}

export interface ITakenCheckpoint extends ICheckpoint {
  /** False when the turn already had a checkpoint: nothing was written. */
  readonly created: boolean;
}

export type CheckpointFileStatus = "added" | "modified" | "deleted" | "other";

export interface ICheckpointFile {
  readonly path: string;
  readonly status: CheckpointFileStatus;
  /** Added and removed lines; both 0 for a binary file. */
  readonly added: number;
  readonly removed: number;
}

export interface ICheckpointDiff {
  readonly files: readonly ICheckpointFile[];
  /** The unified patch of the same range. */
  readonly patch: string;
}

interface IBase {
  /** The working tree of the checkout (or any folder inside it). */
  readonly repo: string;
  readonly run?: GitRunner;
}

/** An id as one safe ref component: everything but letters, digits, `_` and `-` becomes `%XX`. Empty ids are refused. */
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

/** The checkpoints of a session, sorted by `n`. */
export function listCheckpoints(options: IBase & { readonly sessionId: string }): ICheckpoint[] {
  const run = options.run ?? runGit;
  const prefix = sessionPrefix(options.sessionId);
  const out = run(["for-each-ref", "--format=%(refname)%09%(objectname)%09%(contents:subject)", prefix], options.repo);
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

/**
 * Records the working tree as a hidden commit under `refs/agha/checkpoints/<session>/<n>`.
 * It uses a temporary index in the git common dir: the real index, HEAD and branch stay untouched.
 * One checkpoint per (session, turn): a second call returns the first with `created: false`.
 */
export function takeCheckpoint(options: IBase & { readonly sessionId: string; readonly turnId: string }): ITakenCheckpoint {
  const run = options.run ?? runGit;
  const { repo, sessionId, turnId } = options;
  const session = encodeRefPart(sessionId);
  const turn = encodeRefPart(turnId);
  const existing = listCheckpoints({ repo, sessionId, run });
  const same = existing.find((entry) => entry.turnId === turnId);
  if (same !== undefined) return { ...same, created: false };

  const common = resolve(repo, run(["rev-parse", "--git-common-dir"], repo));
  const indexFile = join(common, `agha-checkpoint-${randomBytes(6).toString("hex")}.index`);
  const environment = { ...process.env, GIT_INDEX_FILE: indexFile } as Record<string, string>;
  const inTemp = (args: readonly string[]): string => run(args, repo, { environment });
  try {
    let head: string | null = null;
    try {
      head = run(["rev-parse", "--verify", "-q", "HEAD^{commit}"], repo);
    } catch {
      head = null; // unborn branch: the checkpoint has no parent
    }
    if (head !== null) inTemp(["read-tree", "HEAD"]);
    inTemp(["add", "-A"]);
    const tree = inTemp(["write-tree"]);
    const commit = run(
      [...COMMIT_CONFIG, "commit-tree", tree, ...(head === null ? [] : ["-p", head]), "-m", `${COMMIT_SUBJECT} ${session} ${turn}`],
      repo,
    );
    const n = (existing.at(-1)?.n ?? 0) + 1;
    const ref = checkpointRef(sessionId, n);
    run(["update-ref", ref, commit, ""], repo); // an empty old value: the ref must not exist yet
    return { n, turnId, ref, commit, created: true };
  } finally {
    rmSync(indexFile, { force: true });
    rmSync(`${indexFile}.lock`, { force: true });
  }
}

const STATUS: Record<string, CheckpointFileStatus> = { A: "added", M: "modified", D: "deleted" };

/** The files changed from `from` to `to` (two refs or commits) with the unified patch; plain `git diff`, no renames. */
export function checkpointDiff(options: IBase & { readonly from: string; readonly to: string; readonly path?: string }): ICheckpointDiff {
  const run = options.run ?? runGit;
  const range = [options.from, options.to, "--", ...(options.path === undefined ? [] : [options.path])];
  const base = ["-c", "core.quotePath=false", "diff", "--no-renames", "--no-color", "--no-ext-diff"];
  const statuses = new Map<string, CheckpointFileStatus>();
  const names = run([...base, "--name-status", "-z", ...range], options.repo).split("\0").filter((part) => part !== "");
  for (let i = 0; i + 1 < names.length; i += 2) statuses.set(names[i + 1] ?? "", STATUS[names[i] ?? ""] ?? "other");
  const files: ICheckpointFile[] = [];
  for (const entry of run([...base, "--numstat", "-z", ...range], options.repo).split("\0")) {
    const [added = "", removed = "", ...rest] = entry.split("\t");
    const path = rest.join("\t");
    if (path === "") continue;
    files.push({ path, status: statuses.get(path) ?? "other", added: Number(added) || 0, removed: Number(removed) || 0 });
  }
  return { files, patch: run([...base, ...range], options.repo) };
}

/** Deletes every checkpoint ref of a session; answers how many. */
export function removeCheckpoints(options: IBase & { readonly sessionId: string }): number {
  const run = options.run ?? runGit;
  const all = listCheckpoints(options);
  for (const entry of all) run(["update-ref", "-d", entry.ref], options.repo);
  return all.length;
}
