import { readFileSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, resolve } from "node:path";

import { IndeterminateWhy, markerAbove, probeGit, probeGitAsync } from "./Probe";
import type { IProbeAsyncOptions, IProbeOptions, ProbeResult } from "./Probe";
import { remoteOf } from "./Remotes";
import type { IRemote } from "./Remotes";

/**
 * What can be known about a repo WITHOUT the git executable, from its files (docs/PROJECTS.md, "The marker reader"): the current branch
 * from HEAD, the default branch from `refs/remotes/origin/HEAD`, the remotes from the config, and for a linked worktree the main
 * checkout through the `gitdir:` pointer and the `commondir` file. It is pure (reads files, never writes) and never throws.
 */

export interface IMarkerRepo {
  /** The folder that holds the `.git`. */
  readonly root: string;
  /** The branch HEAD names; null when HEAD is detached or names something other than a branch. */
  readonly branch: string | null;
  /** From `refs/remotes/origin/HEAD` when that file is there (a packed or missing one leaves null). */
  readonly defaultBranch: string | null;
  readonly linkedWorktree: boolean;
  readonly mainCheckout: string | null;
  readonly remotes: readonly IRemote[];
}

const text = (path: string): string | null => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
};

const kindOf = (path: string): "file" | "folder" | null => {
  try {
    const stat = statSync(path);
    return stat.isDirectory() ? "folder" : stat.isFile() ? "file" : null;
  } catch {
    return null;
  }
};

const inside = (base: string, path: string): string => (isAbsolute(path) ? path : resolve(base, path));

/** The remotes of a config file's text: `[remote "name"]` sections with a `url`, `origin` first; a bad text gives none. */
export function remotesOfConfig(config: string): IRemote[] {
  const remotes: IRemote[] = [];
  let name: string | null = null;
  for (const raw of config.split(/\r?\n/)) {
    const line = raw.trim();
    const section = /^\[\s*([A-Za-z0-9.-]+)(?:\s+"((?:[^"\\]|\\.)*)")?\s*\]/.exec(line);
    if (section) {
      name = section[1]!.toLowerCase() === "remote" && section[2] !== undefined ? section[2].replace(/\\(.)/g, "$1") : null;
      continue;
    }
    const url = name === null ? null : /^url\s*=\s*(.*?)\s*$/i.exec(line);
    const value = url?.[1]?.replace(/^"(.*)"$/, "$1");
    if (name !== null && value !== undefined && value !== "" && !remotes.some((one) => one.name === name)) {
      remotes.push(remoteOf(name, value));
    }
  }
  return remotes.sort((a, b) => Number(b.name === "origin") - Number(a.name === "origin"));
}

/** The branch HEAD names: `ref: refs/heads/x` is `x`; a commit id or any other ref is null. */
export function branchOfHead(head: string): string | null {
  const match = /^ref:\s*refs\/heads\/(.+?)\s*$/.exec(head.trim());
  return match?.[1] ?? null;
}

/** The repo whose `.git` (a folder, or a file with a `gitdir:` pointer) is in `dir`; null when it is not a repo (no `.git`, no HEAD, a pointer to nothing). */
export function readMarker(dir: string): IMarkerRepo | null {
  const dot = resolve(dir, ".git");
  const kind = kindOf(dot);
  let gitDir: string;
  if (kind === "folder") {
    gitDir = dot;
  } else if (kind === "file") {
    const pointer = /^gitdir:\s*(.+?)\s*$/m.exec(text(dot) ?? "");
    if (!pointer) return null;
    gitDir = inside(dir, pointer[1]!);
  } else {
    return null;
  }
  const head = text(resolve(gitDir, "HEAD"));
  if (head === null || head.trim() === "") return null;
  const common = text(resolve(gitDir, "commondir"));
  const commonDir = common === null || common.trim() === "" ? gitDir : inside(gitDir, common.trim());
  const linkedWorktree = resolve(commonDir) !== resolve(gitDir);
  const origin = /^ref:\s*refs\/remotes\/origin\/(.+?)\s*$/.exec((text(resolve(commonDir, "refs/remotes/origin/HEAD")) ?? "").trim());
  return {
    root: resolve(dir),
    branch: branchOfHead(head),
    defaultBranch: origin?.[1] ?? null,
    linkedWorktree,
    mainCheckout: linkedWorktree ? (basename(commonDir) === ".git" ? dirname(commonDir) : commonDir) : null,
    remotes: remotesOfConfig(text(resolve(commonDir, "config")) ?? ""),
  };
}

/** The reason text of a probe that could not be answered by git. */
export const GIT_COULD_NOT_RUN = "git could not be run";
/** The two reasons git did not answer, as the warning words them. */
export const GIT_NOT_FOUND_TEXT = "git not found";
export const GIT_TIMED_OUT_TEXT = "git timed out";

/**
 * What a folder is: the git probe, and when git cannot answer (`indeterminate`: not on PATH, a timeout; `error`: `dubious ownership`) the `.git`
 * files read by `readMarker`. `via` says which; `warning` is why git did not answer. A `not-repo` answer is final, and a folder with no readable
 * `.git` keeps the probe's own answer.
 */
export type MarkerProbe = {
  readonly probe: ProbeResult;
  readonly via: "git" | "marker";
  readonly warning: string | null;
  readonly remotes: readonly IRemote[] | null;
};

/** The answer when git did not answer (`indeterminate`, `error`) is read from the `.git` files; shared by `probeOrMarker` and `probeOrMarkerAsync`. */
function withMarker(probe: ProbeResult, path: string): MarkerProbe {
  if (probe.kind !== "indeterminate" && probe.kind !== "error") {
    return { probe, via: "git", warning: null, remotes: null };
  }
  const where = probe.kind === "indeterminate" ? probe.marker : markerAbove(path);
  const found = where === null ? null : readMarker(where);
  if (found === null) {
    return { probe, via: "git", warning: null, remotes: null };
  }
  const warning = `${GIT_COULD_NOT_RUN}: ${probe.kind === "error" ? probe.message : probe.why === IndeterminateWhy.NotFound ? GIT_NOT_FOUND_TEXT : GIT_TIMED_OUT_TEXT}`;
  const repo: ProbeResult = { kind: "repo", root: found.root, branch: found.branch, defaultBranch: found.defaultBranch, linkedWorktree: found.linkedWorktree, mainCheckout: found.mainCheckout };
  return { probe: repo, via: "marker", warning, remotes: found.remotes };
}

export function probeOrMarker(path: string, options: IProbeOptions = {}): MarkerProbe {
  return withMarker(probeGit(path, options), path);
}

/** `probeOrMarker` with an awaited git runner (sync or async): the same answer, and the event loop is free while git runs. */
export async function probeOrMarkerAsync(path: string, options: IProbeAsyncOptions = {}): Promise<MarkerProbe> {
  return withMarker(await probeGitAsync(path, options), path);
}
