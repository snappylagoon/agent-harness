/**
 * `files.tree` (docs/specs/UI_PLUGINS_PLAN.md, the file-explorer proof): one level of the folders granted to a session or a project, for a plugin's file tree.
 * Read-only and never file content. The roots are what the model's file tools may reach: for a session its working folder and the folders given to the file
 * tools, for a project its repos first (the folders its work is in), then its own container folder only when a file is in it; none granted is an empty list, never the disk. A path is served only when its real location (links resolved) is inside a real
 * root, so `..` and a link that points out are refused `path_not_granted`. A link is listed as `link` and never followed. Ignored folders are the ones `file_read` op `list` skips.
 */

import { lstatSync, readdirSync, realpathSync } from "node:fs";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";

import { AiErrorCode } from "@agent-harness/core";
import type { AiCaller } from "@agent-harness/core";
import { SEARCH_SKIPPED, samePlace } from "@agent-harness/agent";
import { SessionForbidden } from "@agent-harness/sessions/services";

import type { IHost } from "../Host";
import { taskFolderRoots } from "./FilesTaskFolder";
import type { TaskFolderRoots } from "./FilesTaskFolder";

/** The most entries of one level; the rest is left out and `truncated` says so. */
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

/** True when the folder, or a folder under it (down to `HOLDS_DEPTH` levels, links not followed), has a file or a link: a skeleton of empty folders has nothing to show. */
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
    // an unreadable or missing folder holds nothing to show
  }
  return false;
}

export async function rootsOf(host: IHost, input: FilesTreeInput): Promise<readonly TreeRoot[]> {
  return (await rootsAndTaskFolder(host, input)).roots;
}

/** The roots, and the task folder they come from when a session in one is given with its project. */
export async function rootsAndTaskFolder(host: IHost, input: FilesTreeInput): Promise<{ readonly roots: readonly TreeRoot[]; readonly taskFolder?: TaskFolderRoots["taskFolder"] }> {
  const found: TreeRoot[] = [];
  if (input.sessionId !== undefined && input.projectId !== undefined) {
    // a session in a task folder of this project: its roots are the folder's worktrees; else the project's roots
    const bound = await taskFolderRoots(host, input.caller, input.sessionId, input.projectId);
    if (bound !== null) {
      return { roots: existing(bound.roots), taskFolder: bound.taskFolder };
    }
  }
  if (input.sessionId !== undefined && input.projectId === undefined) {
    // refused as `getSession` refuses: a caller who cannot view the session lists nothing
    const own = await host.sessionWorkspace({ caller: input.caller, sessionId: input.sessionId });
    if (own.path !== null) {
      found.push({ name: "workspace", path: own.path });
    }
    // the session's reach: a chat's own list (and its project's repos when it asked for them), never the library
    for (const folder of await host.sessionReach(input.sessionId)) {
      found.push({ name: basename(folder.path) || folder.path, path: folder.path, kind: "granted" });
    }
  } else if (input.projectId !== undefined) {
    // refused as `getProject` refuses: a caller who cannot view the project lists nothing
    const { project } = await host.getProject({ caller: input.caller, projectId: input.projectId });
    // the repos are the project's target folders (docs/PROJECTS.md): a session works in them, so they come first. The project's own folder
    // (`rootPath`: `repos/`, `scratch/`, `workspaces/`) is a container, listed last and only when it holds a file
    for (const repo of await host.listProjectRepos({ caller: input.caller, projectId: input.projectId })) {
      found.push({ name: repo.name, path: repo.path, kind: "repo" });
    }
    if (holdsFile(project.rootPath)) {
      found.push({ name: basename(project.rootPath) || project.rootPath, path: project.rootPath, kind: "project" });
    }
  }
  return { roots: existing(found) };
}

/** A root that is not there (a working folder made on first use) has nothing to show, and one folder is listed once, under its first role. */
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

/** `read` is where the folder really is, `shown` the path the caller named: the entries keep the caller's spelling. */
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
