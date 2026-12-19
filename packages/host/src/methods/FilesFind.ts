/**
 * `files.find` (docs/specs/2026-12-15-composer-mentions-plan.md, the composer's `@` mentions): files and folders by name under the folders granted to a session or
 * a project. The same roots as `files.tree` (a chat: its workspace and the shared folders; a project: its root and its repos, never another project's folders).
 * Read-only and never file content. The walk skips the folders `file_read` op `list` skips, never follows a link (a link is not listed either), proves each folder
 * inside its real root, and is bounded: entries visited (`FIND_MAX_VISITED`) and time (`FIND_BUDGET_MS`). When a bound or the limit cuts the answer, `truncated` is true.
 * No root is an empty list, never the disk.
 *
 * **Round by round.** The walk goes one level per round: the top level of every root, then the entries of every folder the round before found, and so on, until
 * a round finds no folder or a bound cuts it. Every folder at the same depth is read in the same round, so a match a few levels down is reached by depth, not
 * by the luck of a queue: a wide folder (a repo's `references/`, `node_modules` is skipped) can no longer spend the whole bound before a sibling branch is
 * looked at. The ranking is applied over every match once the walk ends, so the order the entries were found in does not change the answer, only how much of
 * the tree a cut bound leaves out.
 *
 * **Proved inside the root.** A root is resolved once (`realOf`). Every folder below it is named by a `readdir` entry that is a plain folder (a link is never
 * followed nor listed), so its canonical path is its parent's canonical path plus its name; each folder is `lstat`ed before it is read (a plain folder, not a
 * link swapped in since) and checked with `insideRoot` against the real root. A `realpathSync` per folder (what a plain queue paid) is an order of magnitude
 * slower and cannot be afforded on a real project.
 *
 * **Not searched.** Beside the folders `file_read` op `list` skips, a Rust build output folder is skipped cheaply: a folder named `target` when its parent
 * holds `Cargo.toml` (a Cargo package's target directory) or the folder itself holds `.rustc_info.json` or `CACHEDIR.TAG` (what Cargo writes into its
 * target directory). An ordinary folder named `target` with none of those markers is searched. `SEARCH_SKIPPED` itself is shared with the file tools and
 * is left as it is.
 */

import { lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { SEARCH_SKIPPED } from "@agent-harness/agent";

import type { IHost } from "../Host";
import { insideRoot, realOf, rootsOf } from "./FilesTree";
import type { FilesTreeInput, TreeRoot } from "./FilesTree";

/** Items returned when the caller gives no limit. */
export const FIND_DEFAULT_LIMIT = 30;
/** The most items one call returns; a larger limit is clamped. */
export const FIND_MAX_LIMIT = 100;
/** The most entries (files and folders) one walk looks at. */
export const FIND_MAX_VISITED = 40000;
/** The longest one walk runs, in milliseconds. */
export const FIND_BUDGET_MS = 1500;

export type FindKind = "file" | "folder";
export type FindItem = { readonly name: string; readonly path: string; readonly dir: string; readonly kind: FindKind; readonly root: string };
export type FilesFindInput = Pick<FilesTreeInput, "caller" | "sessionId" | "projectId"> & { readonly query: string; readonly kind?: FindKind | undefined; readonly limit?: number | undefined };
export type FilesFindOutput = { readonly items: readonly FindItem[]; readonly truncated: boolean };

/** How a match ranks: lower is better. */
const Rank = { NamePrefix: 0, NameContains: 1, PathContains: 2 } as const;

type Ranked = { readonly item: FindItem; readonly rank: number };

/** A folder whose entries are still to read: `real` is where it is on disk, built from `realRoot` (the root as the disk names it); `shown` the path the caller names, `rel` the path under `root`. */
type WalkFolder = { readonly real: string; readonly shown: string; readonly rel: string; readonly realRoot: string; readonly root: string };

/** A Rust build output folder under the name `target`: the marker its parent holds, or the ones Cargo writes inside it. */
const RUST_BUILD_MARKERS = ["Cargo.toml"] as const;
const RUST_TARGET_MARKERS = [".rustc_info.json", "CACHEDIR.TAG"] as const;

/** The roots to walk: for a project its own folder first, then the repos; a root inside an earlier one is dropped (it would be walked twice). */
async function findRoots(host: IHost, input: FilesFindInput): Promise<readonly TreeRoot[]> {
  const found = await rootsOf(host, input);
  const all: TreeRoot[] = [...found];
  if (input.projectId !== undefined) {
    const view = await host.getProject({ caller: input.caller, projectId: input.projectId });
    if (realOf(view.project.rootPath) !== null) {
      all.unshift({ name: view.project.name, path: view.project.rootPath });
    }
  }
  const kept: { readonly root: TreeRoot; readonly real: string }[] = [];
  for (const root of all) {
    const real = realOf(root.path) as string;
    if (!kept.some((one) => insideRoot(one.real, real))) {
      kept.push({ root, real });
    }
  }
  return kept.map((one) => one.root);
}

/** The names in a folder, or an empty list when it cannot be read (gone, refused). */
function namesIn(folder: string): readonly string[] {
  try {
    return readdirSync(folder);
  } catch {
    return [];
  }
}

/** True when a folder named `target` is a Rust build output: its parent holds `Cargo.toml` (`beside` is the parent's entries, already read), or it holds `.rustc_info.json` or `CACHEDIR.TAG`. */
function isRustBuildTarget(parent: string, name: string, beside: readonly string[]): boolean {
  if (RUST_BUILD_MARKERS.some((marker) => beside.includes(marker))) {
    return true;
  }
  const inside = namesIn(join(parent, name));
  return RUST_TARGET_MARKERS.some((marker) => inside.includes(marker));
}

function rankOf(name: string, relPath: string, needle: string): number | null {
  if (name.startsWith(needle)) {
    return Rank.NamePrefix;
  }
  if (name.includes(needle)) {
    return Rank.NameContains;
  }
  return relPath.includes(needle) ? Rank.PathContains : null;
}

export async function filesFind(host: IHost, input: FilesFindInput): Promise<FilesFindOutput> {
  const limit = Math.min(Math.max(Math.trunc(input.limit ?? FIND_DEFAULT_LIMIT), 1), FIND_MAX_LIMIT);
  const roots = await findRoots(host, input);
  if (roots.length === 0) {
    return { items: [], truncated: false };
  }
  const needle = input.query.trim().toLowerCase().replaceAll("\\", "/");
  const deadline = Date.now() + FIND_BUDGET_MS;
  const matches: Ranked[] = [];
  let visited = 0;
  let cut = false;

  /** Reads the entries of the folders of one round and returns the folders found in them, the next round. */
  const round = (folders: readonly WalkFolder[]): WalkFolder[] => {
    const deeper: WalkFolder[] = [];
    for (const next of folders) {
      if (cut) {
        break;
      }
      // proved at the read: the folder is a plain folder (not swapped for a link) and its path is inside the real root. `next.real` is built from the
      // canonical root by names `readdir` reported as plain folders (a link is never followed nor listed), so it is canonical while every step is a
      // folder; an `lstat` (a fraction of `realpathSync`'s cost) says the step still is one. A link swapped in is dropped here, never read.
      const real = next.real;
      if (!insideRoot(next.realRoot, real)) {
        continue;
      }
      try {
        if (!lstatSync(real).isDirectory()) {
          continue;
        }
      } catch {
        continue;
      }
      let entries;
      try {
        entries = readdirSync(real, { withFileTypes: true });
      } catch {
        continue;
      }
      let beside: readonly string[] | null = null;
      for (const dirent of entries) {
        if (visited >= FIND_MAX_VISITED || Date.now() > deadline) {
          cut = true;
          break;
        }
        // a link is never listed and never followed
        if (dirent.isSymbolicLink()) {
          continue;
        }
        const isDir = dirent.isDirectory();
        if (!isDir && !dirent.isFile()) {
          continue;
        }
        if (isDir && SEARCH_SKIPPED.has(dirent.name)) {
          continue;
        }
        if (isDir && dirent.name === "target") {
          // the parent's names are the entries just read; the marker read inside `target` only happens after the bound check above
          beside ??= entries.map((entry) => entry.name);
          if (isRustBuildTarget(real, dirent.name, beside)) {
            // a skipped build output still counts as a visited entry, so a bound cutting the walk here is reported in `truncated`
            visited += 1;
            continue;
          }
        }
        visited += 1;
        const rel = next.rel === "" ? dirent.name : `${next.rel}/${dirent.name}`;
        const shown = join(next.shown, dirent.name);
        const kind: FindKind = isDir ? "folder" : "file";
        if (isDir) {
          deeper.push({ real: join(real, dirent.name), shown, rel, realRoot: next.realRoot, root: next.root });
        }
        if (input.kind !== undefined && input.kind !== kind) {
          continue;
        }
        const rank = rankOf(dirent.name.toLowerCase(), rel.toLowerCase(), needle);
        if (rank !== null) {
          matches.push({ item: { name: dirent.name, path: shown, dir: next.shown, kind, root: next.root }, rank });
        }
      }
    }
    return deeper;
  };

  // every root at once, one level per round: the top level of each root, then the entries of every folder the round before found
  let folders: WalkFolder[] = roots.flatMap((root) => {
    const real = realOf(root.path);
    return real === null ? [] : [{ real, shown: root.path, rel: "", realRoot: real, root: root.path }];
  });
  while (folders.length > 0 && !cut) {
    folders = round(folders);
  }

  matches.sort((a, b) => a.rank - b.rank || a.item.path.length - b.item.path.length || (a.item.name < b.item.name ? -1 : a.item.name > b.item.name ? 1 : 0));
  return { items: matches.slice(0, limit).map((one) => one.item), truncated: cut || matches.length > limit };
}
