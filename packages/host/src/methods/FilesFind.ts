/**
 * `files.find` (docs/specs/2026-12-15-composer-mentions-plan.md, the composer's `@` mentions): files and folders by name under the folders granted to a session or
 * a project. The same roots as `files.tree` (a chat: its workspace and the shared folders; a project: its root and its repos, never another project's folders).
 * Read-only and never file content. The walk skips the folders `file_read` op `list` skips, never follows a link (a link is not listed either), proves each folder
 * inside its real root, and is bounded: entries visited and time. When a bound or the limit cuts the answer, `truncated` is true. No root is an empty list, never the disk.
 */

import { readdirSync } from "node:fs";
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
export const FIND_MAX_VISITED = 20000;
/** The longest one walk runs, in milliseconds. */
export const FIND_BUDGET_MS = 1500;

export type FindKind = "file" | "folder";
export type FindItem = { readonly name: string; readonly path: string; readonly dir: string; readonly kind: FindKind; readonly root: string };
export type FilesFindInput = Pick<FilesTreeInput, "caller" | "sessionId" | "projectId"> & { readonly query: string; readonly kind?: FindKind | undefined; readonly limit?: number | undefined };
export type FilesFindOutput = { readonly items: readonly FindItem[]; readonly truncated: boolean };

/** How a match ranks: lower is better. */
const Rank = { NamePrefix: 0, NameContains: 1, PathContains: 2 } as const;

type Ranked = { readonly item: FindItem; readonly rank: number };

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

  for (const root of roots) {
    const realRoot = realOf(root.path) as string;
    // a queue of [where it is read, the path as the caller names it, the path under the root]
    const queue: { read: string; shown: string; rel: string }[] = [{ read: realRoot, shown: root.path, rel: "" }];
    for (let next = queue.shift(); next !== undefined && !cut; next = queue.shift()) {
      const real = realOf(next.read);
      if (real === null || !insideRoot(realRoot, real)) {
        continue;
      }
      let entries;
      try {
        entries = readdirSync(real, { withFileTypes: true });
      } catch {
        continue;
      }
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
        visited += 1;
        const rel = next.rel === "" ? dirent.name : `${next.rel}/${dirent.name}`;
        const shown = join(next.shown, dirent.name);
        const kind: FindKind = isDir ? "folder" : "file";
        if (isDir) {
          queue.push({ read: join(real, dirent.name), shown, rel });
        }
        if (input.kind !== undefined && input.kind !== kind) {
          continue;
        }
        const rank = rankOf(dirent.name.toLowerCase(), rel.toLowerCase(), needle);
        if (rank !== null) {
          matches.push({ item: { name: dirent.name, path: shown, dir: next.shown, kind, root: root.path }, rank });
        }
      }
    }
    if (cut) {
      break;
    }
  }

  matches.sort((a, b) => a.rank - b.rank || a.item.path.length - b.item.path.length || (a.item.name < b.item.name ? -1 : a.item.name > b.item.name ? 1 : 0));
  return { items: matches.slice(0, limit).map((one) => one.item), truncated: cut || matches.length > limit };
}
