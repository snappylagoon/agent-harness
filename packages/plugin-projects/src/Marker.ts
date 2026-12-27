import { readFileSync, statSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, resolve } from "node:path";

import { IndeterminateWhy, markerAbove, probeGitAsync } from "./Probe";
import type { IProbeAsyncOptions, ProbeResult } from "./Probe";
import { remoteOf } from "./Remotes";
import type { IRemote } from "./Remotes";


export interface IMarkerRepo {
  readonly root: string;
  readonly branch: string | null;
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

export function branchOfHead(head: string): string | null {
  const match = /^ref:\s*refs\/heads\/(.+?)\s*$/.exec(head.trim());
  return match?.[1] ?? null;
}

function linkedDir(dir: string, content: string): string | null {
  const pointer = /^gitdir:\s*(.+?)\s*$/m.exec(content);
  return pointer ? inside(dir, pointer[1]!) : null;
}

/** Read only HEAD without queuing Git or blocking the host on filesystem I/O. */
export async function workspaceHead(path: string): Promise<{ branch: string | null } | null> {
  try {
    if (!(await stat(path)).isDirectory()) return null;
    for (let dir = resolve(path); ; dir = dirname(dir)) {
      const dot = resolve(dir, ".git");
      const marker = await stat(dot).catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return null;
        throw error;
      });
      if (marker) {
        const gitDir = marker.isDirectory() ? dot : marker.isFile() ? linkedDir(dir, await readFile(dot, "utf8")) : null;
        if (!gitDir) return null;
        const head = await readFile(resolve(gitDir, "HEAD"), "utf8");
        return head.trim() ? { branch: branchOfHead(head) } : null;
      }
      if (dirname(dir) === dir) return null;
    }
  } catch {
    return null;
  }
}

export function readMarker(dir: string): IMarkerRepo | null {
  const dot = resolve(dir, ".git");
  const kind = kindOf(dot);
  const gitDir = kind === "folder" ? dot : kind === "file" ? linkedDir(dir, text(dot) ?? "") : null;
  if (!gitDir) return null;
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

export const GIT_COULD_NOT_RUN = "git could not be run";
export const GIT_NOT_FOUND_TEXT = "git not found";
export const GIT_TIMED_OUT_TEXT = "git timed out";

export type MarkerProbe = {
  readonly probe: ProbeResult;
  readonly via: "git" | "marker";
  readonly warning: string | null;
  readonly remotes: readonly IRemote[] | null;
};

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

export async function probeOrMarkerAsync(path: string, options: IProbeAsyncOptions = {}): Promise<MarkerProbe> {
  return withMarker(await probeGitAsync(path, options), path);
}
