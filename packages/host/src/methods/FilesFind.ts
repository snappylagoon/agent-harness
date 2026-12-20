
import { lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { SEARCH_SKIPPED } from "@agent-harness/agent";

import type { IHost } from "../Host";
import { insideRoot, realOf, rootsOf } from "./FilesTree";
import type { FilesTreeInput, TreeRoot } from "./FilesTree";

export const FIND_DEFAULT_LIMIT = 30;
export const FIND_MAX_LIMIT = 100;
export const FIND_MAX_VISITED = 40000;
export const FIND_BUDGET_MS = 1500;

export type FindKind = "file" | "folder";
export type FindItem = { readonly name: string; readonly path: string; readonly dir: string; readonly kind: FindKind; readonly root: string };
export type FilesFindInput = Pick<FilesTreeInput, "caller" | "sessionId" | "projectId"> & { readonly query: string; readonly kind?: FindKind | undefined; readonly limit?: number | undefined };
export type FilesFindOutput = { readonly items: readonly FindItem[]; readonly truncated: boolean };

const Rank = { NamePrefix: 0, NameContains: 1, PathContains: 2 } as const;

type Ranked = { readonly item: FindItem; readonly rank: number };

type WalkFolder = { readonly real: string; readonly shown: string; readonly rel: string; readonly realRoot: string; readonly root: string };

const RUST_BUILD_MARKERS = ["Cargo.toml"] as const;
const RUST_TARGET_MARKERS = [".rustc_info.json", "CACHEDIR.TAG"] as const;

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

function namesIn(folder: string): readonly string[] {
  try {
    return readdirSync(folder);
  } catch {
    return [];
  }
}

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

  const round = (folders: readonly WalkFolder[]): WalkFolder[] => {
    const deeper: WalkFolder[] = [];
    for (const next of folders) {
      if (cut) {
        break;
      }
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
          beside ??= entries.map((entry) => entry.name);
          if (isRustBuildTarget(real, dirent.name, beside)) {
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
