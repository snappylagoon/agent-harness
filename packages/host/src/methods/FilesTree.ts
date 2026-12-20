
import { lstatSync, readdirSync, realpathSync } from "node:fs";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";

import { AiErrorCode } from "@agent-harness/core";
import type { AiCaller } from "@agent-harness/core";
import { SEARCH_SKIPPED, samePlace } from "@agent-harness/agent";
import { SessionForbidden } from "@agent-harness/sessions/services";

import type { IHost } from "../Host";
import { taskFolderRoots } from "./FilesTaskFolder";
import type { TaskFolderRoots } from "./FilesTaskFolder";

export const TREE_MAX_ENTRIES = 1000;

export type TreeRootKind = "project" | "repo" | "granted";
export type TreeRoot = { readonly name: string; readonly path: string; readonly kind?: TreeRootKind; readonly branch?: string | null };
export type TreeEntry = { readonly name: string; readonly path: string; readonly kind: "dir" | "file" | "link"; readonly size?: number };
export type FilesTreeInput = { readonly caller: AiCaller; readonly sessionId?: string | undefined; readonly projectId?: string | undefined; readonly path?: string | undefined };
export type FilesTreeOutput = { readonly roots: readonly TreeRoot[]; readonly taskFolder?: TaskFolderRoots["taskFolder"] } | { readonly path: string; readonly entries: readonly TreeEntry[]; readonly truncated: boolean };

export function realOf(path: string): string | null {
  try {
    return realpathSync(path);
  } catch {
    return null;
  }
}

export function insideRoot(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

const HOLDS_DEPTH = 3;

export function holdsFile(folder: string, depth = 0): boolean {
  try {
    for (const dirent of readdirSync(folder, { withFileTypes: true })) {
      if (dirent.isFile() || dirent.isSymbolicLink()) {
        return true;
      }
      if (dirent.isDirectory() && depth < HOLDS_DEPTH && holdsFile(join(folder, dirent.name), depth + 1)) {
        return true;
      }
    }
  } catch {
  }
  return false;
}

export async function rootsOf(host: IHost, input: FilesTreeInput): Promise<readonly TreeRoot[]> {
  return (await rootsAndTaskFolder(host, input)).roots;
}

export async function rootsAndTaskFolder(host: IHost, input: FilesTreeInput): Promise<{ readonly roots: readonly TreeRoot[]; readonly taskFolder?: TaskFolderRoots["taskFolder"] }> {
  const found: TreeRoot[] = [];
  if (input.sessionId !== undefined && input.projectId !== undefined) {
    const bound = await taskFolderRoots(host, input.caller, input.sessionId, input.projectId);
    if (bound !== null) {
      return { roots: existing(bound.roots), taskFolder: bound.taskFolder };
    }
  }
  if (input.sessionId !== undefined && input.projectId === undefined) {
    const own = await host.sessionWorkspace({ caller: input.caller, sessionId: input.sessionId });
    if (own.path !== null) {
      found.push({ name: "workspace", path: own.path });
    }
    for (const folder of await host.sessionReach(input.sessionId)) {
      found.push({ name: basename(folder.path) || folder.path, path: folder.path, kind: "granted" });
    }
  } else if (input.projectId !== undefined) {
    const { project } = await host.getProject({ caller: input.caller, projectId: input.projectId });
    for (const repo of await host.listProjectRepos({ caller: input.caller, projectId: input.projectId })) {
      found.push({ name: repo.name, path: repo.path, kind: "repo" });
    }
    if (holdsFile(project.rootPath)) {
      found.push({ name: basename(project.rootPath) || project.rootPath, path: project.rootPath, kind: "project" });
    }
  }
  return { roots: existing(found) };
}

function existing(found: readonly TreeRoot[]): readonly TreeRoot[] {
  const kept: TreeRoot[] = [];
  for (const root of found) {
    const real = realOf(root.path);
    if (real !== null && !kept.some((one) => samePlace(realOf(one.path) as string, real))) {
      kept.push(root);
    }
  }
  return kept;
}

export function refused(path: string): SessionForbidden {
  return new SessionForbidden(AiErrorCode.PathNotGranted, `'${path}' is not inside a folder granted to this session or project`);
}

function level(read: string, shown: string): { readonly entries: TreeEntry[]; readonly truncated: boolean } {
  const all: TreeEntry[] = [];
  for (const dirent of readdirSync(read, { withFileTypes: true })) {
    const full = join(shown, dirent.name);
    const onDisk = join(read, dirent.name);
    if (dirent.isSymbolicLink()) {
      all.push({ name: dirent.name, path: full, kind: "link" });
    } else if (dirent.isDirectory()) {
      if (!SEARCH_SKIPPED.has(dirent.name)) {
        all.push({ name: dirent.name, path: full, kind: "dir" });
      }
    } else if (dirent.isFile()) {
      all.push({ name: dirent.name, path: full, kind: "file", size: lstatSync(onDisk).size });
    }
  }
  const rank = (entry: TreeEntry): number => (entry.kind === "file" ? 1 : 0);
  all.sort((a, b) => rank(a) - rank(b) || a.name.toLowerCase().localeCompare(b.name.toLowerCase()) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return { entries: all.slice(0, TREE_MAX_ENTRIES), truncated: all.length > TREE_MAX_ENTRIES };
}

export async function filesTree(host: IHost, input: FilesTreeInput): Promise<FilesTreeOutput> {
  const { roots, taskFolder } = await rootsAndTaskFolder(host, input);
  if (input.path === undefined) {
    return taskFolder === undefined ? { roots } : { roots, taskFolder };
  }
  const path = resolve(input.path);
  const real = realOf(path);
  const granted = real !== null && roots.some((root) => insideRoot(realOf(root.path) as string, real));
  if (!granted || !lstatSync(real).isDirectory()) {
    throw refused(input.path);
  }
  return { path, ...level(real, path) };
}
