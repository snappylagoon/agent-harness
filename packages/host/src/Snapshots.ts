import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, rmSync, rmdirSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, parse, resolve, sep } from "node:path";

import { holdsSecrets } from "@agent-harness/agent";
import { AsyncLock } from "@agent-harness/core/Async";
import { HostLogKind, HostLogLevel, hostLog } from "@agent-harness/core/HostLog";
import { runGitAsync } from "@agent-harness/plugin-projects";
import { GitLane } from "@agent-harness/plugin-projects/GitAsync";
import type { GitRunnerLike } from "@agent-harness/plugin-projects";

// The per-turn snapshot of a session's working folder (docs/specs/FREEHAND_ADOPTION_PLAN.md, F6a): a hidden git
// repository per session, outside the folder, one ref per turn. The user's folder is never written to.

/** Why a checkpoint was not taken (`{ off: reason }`). */
export const SnapshotOff = {
  NoFolder: "no_folder",
  HomeOrRoot: "home_or_root",
  TooManyFiles: "too_many_files",
  BadId: "bad_id",
  Locked: "locked",
  GitFailed: "git_failed",
  /** The host was given no `snapshotsDir`. */
  Disabled: "disabled",
} as const;
export type SnapshotOffReason = (typeof SnapshotOff)[keyof typeof SnapshotOff];

export interface SnapshotOffResult {
  readonly off: SnapshotOffReason;
  /** The failure's own text for `git_failed`. */
  readonly detail?: string;
}

export interface Checkpoint {
  readonly turnId: string;
  readonly commit: string;
  /** Files kept in this snapshot. */
  readonly files: number;
}

export type SnapshotStatus = "added" | "modified" | "deleted" | "renamed";

export interface SnapshotChange {
  readonly path: string;
  readonly status: SnapshotStatus;
  /** The old path of a rename. */
  readonly from?: string;
}

/** The snapshot id of the state of the folder when a turn started (the turn's own id names the state when it ended). */
export const baseSnapshotId = (turnId: string): string => `${turnId}.base`;

/** A changed file with its line counts (null for a binary file). */
export interface SnapshotFileStat extends SnapshotChange {
  readonly added: number | null;
  readonly removed: number | null;
}

/** The same three kinds as `DiffLine` of the protocol (protocol/src/Diff.ts); the protocol maps them. */
export interface SnapshotDiffLine {
  readonly kind: "same" | "removed" | "added";
  readonly text: string;
}

export interface SnapshotHunk {
  /** The `@@ -a,b +c,d @@` line. */
  readonly header: string;
  readonly lines: SnapshotDiffLine[];
}

export interface SnapshotFileDiff extends SnapshotFileStat {
  readonly binary: boolean;
  readonly hunks: SnapshotHunk[];
}

/** One turn of a session, in order (`ended` is false while it has no end snapshot). */
export interface SnapshotTurn {
  readonly turnId: string;
  readonly ended: boolean;
}

export type RestoreResult =
  | { readonly undone: SnapshotChange[] }
  /** Nothing was written: files changed since the range ended (`conflicts`), or other sessions work in the same folder (`overlap`, their ids). */
  | { readonly conflicts: string[]; readonly overlap: string[] }
  | SnapshotOffResult;

export interface TurnSnapshotsOptions {
  /** Where the hidden repositories and lock files live: `<app data>/snapshots`. */
  readonly snapshotsDir: string;
  /** The git runner (default `runGitAsync`). */
  readonly run?: GitRunnerLike;
  /** List the files with `git ls-files` when the folder is a git repository (default true); false always walks. */
  readonly useGitList?: boolean;
  /** More files than this turns snapshots off (default 50,000). */
  readonly maxFiles?: number;
  /** A file over this many bytes is left out (default 1 MB). */
  readonly maxFileBytes?: number;
  /** How long a checkpoint waits for the session lock (default 30 s). */
  readonly lockTimeoutMs?: number;
  /** A lock older than this is free (default 2 minutes). */
  readonly staleLockMs?: number;
}

export interface TurnSnapshots {
  checkpoint(sessionId: string, folder: string | null | undefined, turnId: string): Promise<Checkpoint | SnapshotOffResult>;
  changes(sessionId: string, fromTurnId: string, toTurnId: string): Promise<{ readonly changes: SnapshotChange[] } | SnapshotOffResult>;
  /** The snapshot ids that exist. */
  list(sessionId: string): Promise<string[]>;
  /** The turns in the order their start snapshots were taken. */
  turns(sessionId: string): Promise<SnapshotTurn[] | SnapshotOffResult>;
  /** The files that changed between two snapshots, with their line counts. */
  stat(sessionId: string, fromId: string, toId: string): Promise<{ readonly files: SnapshotFileStat[] } | SnapshotOffResult>;
  /** The unified hunks of the files that changed between two snapshots (one file when `path` is given). */
  diff(sessionId: string, fromId: string, toId: string, path?: string): Promise<{ readonly files: SnapshotFileDiff[] } | SnapshotOffResult>;
  /**
   * Puts every file that changed between `fromId` and `toId` back to its state at `fromId`: files added are deleted, the others written back.
   * Refused, with nothing written, when a file differs from `toId` now or another session's snapshots overlap the folder.
   */
  restore(sessionId: string, fromId: string, toId: string): Promise<RestoreResult>;

  /** Deletes the hidden repository. */
  remove(sessionId: string): Promise<void>;
  /** Resolves when no checkpoint of the session is running (never rejects). */
  settled(sessionId: string): Promise<void>;
}

export const DEFAULT_MAX_FILES = 50_000;
export const DEFAULT_MAX_FILE_BYTES = 1_048_576;
const SKIPPED_NAMES = ["node_modules", ".venv", "__pycache__", ".git", "dist", "target"];
const SAFE_ID = /^[A-Za-z0-9._-]+$/;
const TURN_REF = "refs/turns/";
const BATCH = 200;
const FOLDER_FILE = "folder.txt";
const ORDER_FILE = "order.txt";

const tick = (ms = 0): Promise<void> => new Promise((done) => setTimeout(done, ms));

class TooMany extends Error {}

interface Walked {
  /** Posix paths kept. */
  readonly kept: Set<string>;
  /** Posix paths (files or whole folders) left out for the exclude file. */
  readonly excluded: string[];
}

/** How many entries the walk reads before it hands the event loop back. */
const YIELD_EVERY = 200;
const yieldLoop = (): Promise<void> => new Promise((done) => setImmediate(done));

/** Keeps or leaves out one file path. A file over the cap, or one that may hold secrets, goes to `excluded`. */
async function keep(full: string, path: string, walked: Walked, maxFileBytes: number): Promise<void> {
  let big = false;
  if (!holdsSecrets(path)) {
    try {
      big = (await stat(full)).size > maxFileBytes;
    } catch {
      return; // gone while we read
    }
  }
  if (big || holdsSecrets(path)) {
    walked.excluded.push(path);
  } else {
    walked.kept.add(path);
  }
}

/** The async walk: it yields to the event loop every `YIELD_EVERY` entries, so a big folder never freezes the host. */
async function walk(folder: string, maxFiles: number, maxFileBytes: number): Promise<Walked> {
  const walked: Walked = { kept: new Set<string>(), excluded: [] };
  let seen = 0;
  let steps = 0;
  const visit = async (dir: string, rel: string): Promise<void> => {
    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (++steps % YIELD_EVERY === 0) await yieldLoop();
      if (SKIPPED_NAMES.includes(entry.name)) {
        continue;
      }
      const path = rel === "" ? entry.name : `${rel}/${entry.name}`;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        // A nested repository is not ours to store: git would make it a gitlink.
        if (existsSync(join(full, ".git"))) {
          walked.excluded.push(`${path}/`);
          continue;
        }
        await visit(full, path);
        continue;
      }
      seen += 1;
      if (seen > maxFiles) {
        throw new TooMany();
      }
      await keep(full, path, walked, maxFileBytes);
    }
  };
  await visit(folder, "");
  return walked;
}

/**
 * The file list from git when the folder is a repository: tracked files and untracked files that are not ignored (one process, no walk).
 * Null when git cannot answer; the caller then walks. Ignored files are not snapshotted on this path.
 */
async function listFromGit(folder: string, run: GitRunnerLike, maxFiles: number, maxFileBytes: number): Promise<Walked | null> {
  if (!existsSync(join(folder, ".git"))) return null;
  let text: string;
  try {
    text = await run(["ls-files", "-z", "--cached", "--others", "--exclude-standard"], folder, { timeoutMs: 120_000, raw: true });
  } catch {
    return null;
  }
  const walked: Walked = { kept: new Set<string>(), excluded: [] };
  const paths = [...new Set(text.split("\0").filter((path) => path !== ""))];
  if (paths.length > maxFiles * 2) throw new TooMany();
  let seen = 0;
  for (const raw of paths) {
    if (++seen % YIELD_EVERY === 0) await yieldLoop();
    if (raw.endsWith("/")) {
      walked.excluded.push(raw); // a nested repository
      continue;
    }
    if (raw.split("/").some((part) => SKIPPED_NAMES.includes(part))) continue;
    if (walked.kept.size + walked.excluded.length >= maxFiles) throw new TooMany();
    await keep(join(folder, raw), raw, walked, maxFileBytes);
  }
  return walked;
}

/** One anchored gitignore line for `path` (glob characters escaped). */
function ignoreLine(path: string): string {
  return `/${path.replace(/[\\[\]*?]/g, "\\$&").replace(/^([#!])/, "\\$1").replace(/ $/, "\\ ")}`;
}

function sameDir(a: string, b: string): boolean {
  const norm = (value: string): string => (process.platform === "win32" ? resolve(value).toLowerCase() : resolve(value));
  return norm(a) === norm(b);
}

export function createTurnSnapshots(options: TurnSnapshotsOptions): TurnSnapshots {
  const base = options.run ?? runGitAsync;
  // every snapshot git call goes through the snapshot lane: a slow snapshot never starves turn_changes.list, branches.list or branch changes
  const run: GitRunnerLike = (args, cwd, gitOptions) => base(args, cwd, { lane: GitLane.Snapshot, ...gitOptions });
  // one checkpoint or restore at a time in this host: the walk and the git calls of two sessions never pile up
  const queue = new AsyncLock();
  const useGitList = options.useGitList ?? true;
  const maxFiles = options.maxFiles ?? DEFAULT_MAX_FILES;
  const maxFileBytes = options.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;
  const lockTimeoutMs = options.lockTimeoutMs ?? 30_000;
  const staleLockMs = options.staleLockMs ?? 120_000;
  const root = options.snapshotsDir;
  const pending = new Map<string, Set<Promise<unknown>>>();

  const gitDir = (sessionId: string): string => join(root, `${sessionId}.git`);

  async function withLock<T>(sessionId: string, work: () => Promise<T>): Promise<T | undefined> {
    mkdirSync(root, { recursive: true });
    const lock = join(root, `${sessionId}.lock`);
    const deadline = Date.now() + lockTimeoutMs;
    let delay = 5;
    for (;;) {
      try {
        closeSync(openSync(lock, "wx"));
        break;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
          throw error;
        }
        try {
          if (Date.now() - statSync(lock).mtimeMs > staleLockMs) {
            unlinkSync(lock);
            continue;
          }
        } catch {
          continue; // released between the open and the stat
        }
        if (Date.now() > deadline) {
          return undefined;
        }
        await tick(delay);
        delay = Math.min(delay * 2, 100);
      }
    }
    try {
      return await work();
    } finally {
      rmSync(lock, { force: true });
    }
  }

  function configArgs(sessionId: string): string[] {
    const hidden = gitDir(sessionId);
    const settings: Record<string, string> = {
      "core.fsmonitor": "false",
      "core.untrackedCache": "false",
      "core.autocrlf": "false",
      "core.safecrlf": "false",
      "core.longpaths": "true",
      // The index casing is the truth: a case-only rename is a delete plus an add (see `checkpoint`).
      "core.ignorecase": "false",
      "core.hooksPath": join(hidden, "no-hooks"),
      "core.excludesFile": join(hidden, "no-excludes"),
      "core.attributesFile": join(hidden, "no-excludes"),
      "commit.gpgsign": "false",
      "gc.auto": "0",
      "user.name": "agent-harness",
      "user.email": "snapshots@agent-harness.invalid",
    };
    return Object.entries(settings).flatMap(([key, value]) => ["-c", `${key}=${value}`]);
  }

  const gitArgs = (sessionId: string, folder: string, args: string[]): string[] => [
    "--git-dir", gitDir(sessionId), "--work-tree", folder, ...configArgs(sessionId), ...args,
  ];

  /** Runs git after a yield, so two checkpoints of one process still hand over between steps. */
  async function step(sessionId: string, folder: string, args: string[]): Promise<string> {
    await tick();
    return await run(gitArgs(sessionId, folder, args), folder, { timeoutMs: 300_000 });
  }

  async function init(sessionId: string, folder: string): Promise<void> {
    const hidden = gitDir(sessionId);
    if (existsSync(join(hidden, "HEAD"))) {
      return;
    }
    await run(["init", "-q", "--bare", hidden], root);
    mkdirSync(join(hidden, "no-hooks"), { recursive: true });
    writeFileSync(join(hidden, "no-excludes"), "");
    // The same values are kept in the repository's own config, so a later reader sees them. One write of the file, not one git
    // process per key (a config process costs about 100 ms on a Windows host with a virus scanner).
    const sections = new Map<string, string[]>();
    const args = configArgs(sessionId);
    for (let i = 0; i < args.length; i += 2) {
      const [name, value] = (args[i + 1] ?? "").split(/=(.*)/s);
      const dot = (name ?? "").indexOf(".");
      const section = (name ?? "").slice(0, dot);
      const quoted = (value ?? "").replace(/\\/g, "\\\\").replace(/"/g, '\\"');
      sections.set(section, [...(sections.get(section) ?? []), `\t${(name ?? "").slice(dot + 1)} = "${quoted}"`]);
    }
    sections.set("core", [...(sections.get("core") ?? []), "\tbare = false"]);
    const text = [...sections].map(([section, lines]) => `[${section}]\n${lines.join("\n")}\n`).join("");
    appendFileSync(join(hidden, "config"), text);
  }

  async function take(sessionId: string, folder: string, turnId: string): Promise<Checkpoint | SnapshotOffResult> {
    await init(sessionId, folder);
    writeFileSync(join(gitDir(sessionId), FOLDER_FILE), folder);
    let walked: Walked;
    try {
      await tick();
      const started = performance.now();
      walked = (useGitList ? await listFromGit(folder, run, maxFiles, maxFileBytes) : null) ?? (await walk(folder, maxFiles, maxFileBytes));
      hostLog(HostLogLevel.Debug, HostLogKind.Snapshot, { phase: "list", files: walked.kept.size, ms: Math.round(performance.now() - started) });
    } catch (error) {
      if (error instanceof TooMany) {
        return { off: SnapshotOff.TooManyFiles };
      }
      throw error;
    }
    const hidden = gitDir(sessionId);
    mkdirSync(join(hidden, "info"), { recursive: true });
    writeFileSync(join(hidden, "info", "exclude"), `${[...SKIPPED_NAMES, ...walked.excluded.map(ignoreLine)].join("\n")}\n`);
    // Anything tracked that is not kept now (deleted, grown over the cap, or only re-cased) leaves the index first.
    const tracked = (await step(sessionId, folder, ["ls-files", "-z"])).split("\0").filter((path) => path !== "");
    const stale = tracked.filter((path) => !walked.kept.has(path));
    for (let i = 0; i < stale.length; i += BATCH) {
      await step(sessionId, folder, ["rm", "--cached", "-q", "--ignore-unmatch", "--", ...stale.slice(i, i + BATCH)]);
    }
    await step(sessionId, folder, ["add", "-A"]);
    await step(sessionId, folder, ["commit", "-q", "--allow-empty", "--no-verify", "-m", `turn ${turnId}`]);
    const commit = await step(sessionId, folder, ["rev-parse", "HEAD"]);
    await step(sessionId, folder, ["update-ref", `${TURN_REF}${turnId}`, commit]);
    appendFileSync(join(gitDir(sessionId), ORDER_FILE), `${turnId}\n`);
    return { turnId, commit, files: walked.kept.size };
  }

  async function checkpoint(sessionId: string, folder: string | null | undefined, turnId: string): Promise<Checkpoint | SnapshotOffResult> {
    if (!SAFE_ID.test(sessionId) || !SAFE_ID.test(turnId)) {
      return { off: SnapshotOff.BadId };
    }
    if (!folder || !existsSync(folder) || !statSync(folder).isDirectory()) {
      return { off: SnapshotOff.NoFolder };
    }
    if (sameDir(folder, homedir()) || sameDir(folder, parse(resolve(folder)).root)) {
      return { off: SnapshotOff.HomeOrRoot };
    }
    try {
      const done = await queue.run(() => withLock(sessionId, () => take(sessionId, resolve(folder), turnId)));
      return done ?? { off: SnapshotOff.Locked };
    } catch (error) {
      return { off: SnapshotOff.GitFailed, detail: error instanceof Error ? error.message : String(error) };
    }
  }

  const parseChanges = (text: string): SnapshotChange[] => {
    const parts = text.split("\0").filter((part) => part !== "");
    const out: SnapshotChange[] = [];
    for (let i = 0; i < parts.length; i += 1) {
      const code = parts[i] ?? "";
      if (code.startsWith("R") || code.startsWith("C")) {
        out.push({ status: "renamed", from: parts[i + 1] ?? "", path: parts[i + 2] ?? "" });
        i += 2;
        continue;
      }
      const path = parts[i + 1] ?? "";
      i += 1;
      out.push({ path, status: code.startsWith("A") || code.startsWith("C") ? "added" : code.startsWith("D") ? "deleted" : "modified" });
    }
    return out;
  };

  const failed = (error: unknown): SnapshotOffResult => ({ off: SnapshotOff.GitFailed, detail: error instanceof Error ? error.message : String(error) });

  const folderOf = (sessionId: string): string | null => {
    try {
      return readFileSync(join(gitDir(sessionId), FOLDER_FILE), "utf8");
    } catch {
      return null;
    }
  };

  const ref = (id: string): string => `${TURN_REF}${id}`;
  const goodIds = (...ids: string[]): boolean => ids.every((id) => SAFE_ID.test(id));
  const plain = async (sessionId: string, args: string[]): Promise<string> => await run(["--git-dir", gitDir(sessionId), "-c", "core.quotepath=false", ...args], root);
  const inBatches = <T>(items: T[]): T[][] => Array.from({ length: Math.ceil(items.length / BATCH) }, (_, i) => items.slice(i * BATCH, (i + 1) * BATCH));

  const numstatOf = async (sessionId: string, fromId: string, toId: string): Promise<Map<string, [number | null, number | null]>> => {
    const parts = (await plain(sessionId, ["diff", "--numstat", "-M", "-z", ref(fromId), ref(toId)])).split("\0");
    const out = new Map<string, [number | null, number | null]>();
    const count = (text: string | undefined): number | null => (text === "-" || text === undefined ? null : Number(text));
    for (let i = 0; i < parts.length; i += 1) {
      const found = /^(\d+|-)\t(\d+|-)\t([\s\S]*)$/.exec(parts[i] ?? "");
      if (found === null) {
        continue;
      }
      let path = found[3] ?? "";
      if (path === "") {
        // a rename: the next two parts are the old and the new path
        path = parts[i + 2] ?? "";
        i += 2;
      }
      out.set(path, [count(found[1]), count(found[2])]);
    }
    return out;
  };

  const statOf = async (sessionId: string, fromId: string, toId: string): Promise<SnapshotFileStat[]> => {
    const [names, counts] = await Promise.all([plain(sessionId, ["diff", "--name-status", "-M", "-z", ref(fromId), ref(toId)]), numstatOf(sessionId, fromId, toId)]);
    const changes = parseChanges(names);
    return changes.map((change) => ({ ...change, added: counts.get(change.path)?.[0] ?? null, removed: counts.get(change.path)?.[1] ?? null }));
  };

  /** One section per file, in the order `diff --name-status` lists them. */
  const parsePatch = (text: string): { binary: boolean; hunks: SnapshotHunk[] }[] => {
    const sections: { binary: boolean; hunks: SnapshotHunk[] }[] = [];
    for (const line of text.split("\n")) {
      if (line.startsWith("diff --git ")) {
        sections.push({ binary: false, hunks: [] });
        continue;
      }
      const section = sections[sections.length - 1];
      if (section === undefined) {
        continue;
      }
      const hunk = section.hunks[section.hunks.length - 1];
      if (line.startsWith("@@")) {
        section.hunks.push({ header: line, lines: [] });
      } else if (hunk === undefined) {
        section.binary = section.binary || line.startsWith("Binary files ") || line.startsWith("GIT binary patch");
      } else if (line.startsWith("+")) {
        hunk.lines.push({ kind: "added", text: line.slice(1) });
      } else if (line.startsWith("-")) {
        hunk.lines.push({ kind: "removed", text: line.slice(1) });
      } else if (line.startsWith(" ")) {
        hunk.lines.push({ kind: "same", text: line.slice(1) });
      }
    }
    return sections;
  };

  /** Other sessions whose folder overlaps `folder` and that took a snapshot at or after `sinceSeconds`. */
  async function overlapping(sessionId: string, folder: string, sinceSeconds: number): Promise<string[]> {
    const key = (value: string): string => (process.platform === "win32" ? resolve(value).toLowerCase() : resolve(value));
    const mine = key(folder);
    const found: string[] = [];
    for (const name of existsSync(root) ? readdirSync(root) : []) {
      const other = name.endsWith(".git") ? name.slice(0, -4) : "";
      const theirs = other === "" || other === sessionId ? null : folderOf(other);
      if (theirs === null) {
        continue;
      }
      const there = key(theirs);
      if (mine !== there && !mine.startsWith(there + sep) && !there.startsWith(mine + sep)) {
        continue;
      }
      try {
        const last = Number(await plain(other, ["for-each-ref", "--sort=-committerdate", "--count=1", "--format=%(committerdate:unix)", TURN_REF]));
        if (last >= sinceSeconds) {
          found.push(other);
        }
      } catch {
        // a repository that cannot be read is not working in the folder
      }
    }
    return found;
  }

  /** The files of `changes` whose working copy is not what the snapshot `toId` holds. */
  async function changedSince(sessionId: string, folder: string, changes: SnapshotChange[], toId: string): Promise<string[]> {
    const present = changes.filter((change) => change.status !== "deleted");
    const wanted = new Map<string, string>();
    for (const part of inBatches(present.map((change) => change.path))) {
      for (const row of (await plain(sessionId, ["--literal-pathspecs", "ls-tree", "-r", "-z", ref(toId), "--", ...part])).split("\0")) {
        const found = /^\d+ blob (\w+)\t([\s\S]*)$/.exec(row);
        if (found !== null) {
          wanted.set(found[2] ?? "", found[1] ?? "");
        }
      }
    }
    const hashes = new Map<string, string>();
    for (const part of inBatches(present.map((change) => change.path).filter((path) => existsSync(join(folder, path))))) {
      const out = (await run(gitArgs(sessionId, folder, ["hash-object", "--no-filters", "--", ...part]), folder)).split("\n");
      part.forEach((path, i) => hashes.set(path, (out[i] ?? "").trim()));
    }
    const conflicts: string[] = [];
    for (const change of changes) {
      if (change.status === "deleted") {
        if (existsSync(join(folder, change.path))) {
          conflicts.push(change.path);
        }
      } else if (hashes.get(change.path) !== wanted.get(change.path)) {
        conflicts.push(change.path);
      } else if (change.from !== undefined && change.from.toLowerCase() !== change.path.toLowerCase() && existsSync(join(folder, change.from))) {
        // the old name came back (a case-only rename is the same file on a case-blind disk, so it is not looked at)
        conflicts.push(change.from);
      }
    }
    return conflicts;
  }

  async function restoreOf(sessionId: string, fromId: string, toId: string): Promise<RestoreResult> {
    const folder = folderOf(sessionId);
    if (folder === null || !existsSync(folder)) {
      return { off: SnapshotOff.NoFolder };
    }
    const done = await queue.run(() => withLock(sessionId, async (): Promise<RestoreResult> => {
      const changes = parseChanges(await plain(sessionId, ["diff", "--name-status", "-M", "-z", ref(fromId), ref(toId)]));
      const since = Number(await plain(sessionId, ["log", "-1", "--format=%ct", ref(fromId)]));
      const overlap = await overlapping(sessionId, folder, since);
      const conflicts = await changedSince(sessionId, folder, changes, toId);
      if (overlap.length > 0 || conflicts.length > 0) {
        return { conflicts, overlap };
      }
      // what the range added goes first (a case-only rename frees the name), then everything else is written back from `fromId`
      for (const change of changes.filter((one) => one.status === "added" || one.status === "renamed")) {
        const file = join(folder, change.path);
        rmSync(file, { force: true });
        for (let dir = dirname(file); dir.length > folder.length; dir = dirname(dir)) {
          try {
            rmdirSync(dir);
          } catch {
            break; // not empty
          }
        }
      }
      const back = changes.flatMap((change) => (change.status === "added" ? [] : [change.status === "renamed" ? (change.from ?? "") : change.path]));
      for (const part of inBatches(back)) {
        await step(sessionId, folder, ["--literal-pathspecs", "checkout", ref(fromId), "--", ...part]);
      }
      return { undone: changes };
    }));
    return done ?? { off: SnapshotOff.Locked };
  }

  return {
    checkpoint(sessionId, folder, turnId) {
      const started = checkpoint(sessionId, folder, turnId);
      const set = pending.get(sessionId) ?? new Set<Promise<unknown>>();
      pending.set(sessionId, set);
      set.add(started);
      void started.finally(() => {
        set.delete(started);
        if (set.size === 0) {
          pending.delete(sessionId);
        }
      });
      return started;
    },
    async changes(sessionId, fromTurnId, toTurnId) {
      if (!SAFE_ID.test(sessionId) || !SAFE_ID.test(fromTurnId) || !SAFE_ID.test(toTurnId)) {
        return { off: SnapshotOff.BadId };
      }
      try {
        const text = await run(
          ["--git-dir", gitDir(sessionId), "-c", "core.quotepath=false", "diff", "--name-status", "-M", "-z", `${TURN_REF}${fromTurnId}`, `${TURN_REF}${toTurnId}`],
          root,
        );
        return { changes: parseChanges(text) };
      } catch (error) {
        return { off: SnapshotOff.GitFailed, detail: error instanceof Error ? error.message : String(error) };
      }
    },
    async list(sessionId) {
      if (!SAFE_ID.test(sessionId) || !existsSync(gitDir(sessionId))) {
        return [];
      }
      const text = await run(["--git-dir", gitDir(sessionId), "for-each-ref", "--format=%(refname:short)", TURN_REF], root);
      return text.split("\n").filter((line) => line !== "").map((line) => line.replace(/^turns\//, ""));
    },
    async turns(sessionId) {
      if (!goodIds(sessionId)) {
        return { off: SnapshotOff.BadId };
      }
      try {
        const have = new Set(await this.list(sessionId));
        const order = existsSync(join(gitDir(sessionId), ORDER_FILE)) ? readFileSync(join(gitDir(sessionId), ORDER_FILE), "utf8").split("\n") : [];
        const started = [...new Set(order.filter((id) => id.endsWith(".base") && have.has(id)).map((id) => id.slice(0, -5)))];
        return started.map((turnId) => ({ turnId, ended: have.has(turnId) }));
      } catch (error) {
        return failed(error);
      }
    },
    async stat(sessionId, fromId, toId) {
      if (!goodIds(sessionId, fromId, toId)) {
        return { off: SnapshotOff.BadId };
      }
      try {
        return { files: await statOf(sessionId, fromId, toId) };
      } catch (error) {
        return failed(error);
      }
    },
    async diff(sessionId, fromId, toId, path) {
      if (!goodIds(sessionId, fromId, toId)) {
        return { off: SnapshotOff.BadId };
      }
      try {
        const [patch, stats] = await Promise.all([plain(sessionId, ["diff", "-U3", "-M", "--no-color", "--no-ext-diff", ref(fromId), ref(toId)]), statOf(sessionId, fromId, toId)]);
        const sections = parsePatch(patch);
        const all = stats.map((file, i) => ({ ...file, binary: sections[i]?.binary ?? false, hunks: sections[i]?.hunks ?? [] }));
        return { files: path === undefined ? all : all.filter((file) => file.path === path) };
      } catch (error) {
        return failed(error);
      }
    },
    async restore(sessionId, fromId, toId) {
      if (!goodIds(sessionId, fromId, toId)) {
        return { off: SnapshotOff.BadId };
      }
      try {
        return await restoreOf(sessionId, fromId, toId);
      } catch (error) {
        return failed(error);
      }
    },
    async remove(sessionId) {
      if (SAFE_ID.test(sessionId)) {
        rmSync(gitDir(sessionId), { recursive: true, force: true });
      }
    },
    async settled(sessionId) {
      await Promise.allSettled([...(pending.get(sessionId) ?? [])]);
    },
  };
}
