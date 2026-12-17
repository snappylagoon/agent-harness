import { existsSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";

import { readToolFolder } from "./Store";
import type { ToolRead } from "./Store";

/**
 * Where script tools live. The user scope is the app data `tools` folder; the project scope is `<project root>/.agent-harness/tools`. The project root is plain
 * data from the caller (the host binds a session to its project); it is null when the session has no project.
 */

export const ToolScope = { user: "user", project: "project" } as const;
export type ToolScope = (typeof ToolScope)[keyof typeof ToolScope];

export interface IToolRoots {
  readonly userDir: string;
  readonly projectRoot: string | null;
}

export const PROJECT_TOOLS_SUBDIR = [".agent-harness", "tools"] as const;

/** The tools folder of a scope; throws a clear refusal for the project scope without a project. */
export function toolsDirOf(scope: ToolScope, roots: IToolRoots): string {
  if (scope === ToolScope.user) {
    return resolve(roots.userDir);
  }
  if (roots.projectRoot === null) {
    throw new Error("the project scope is not available: this session has no project");
  }
  return join(resolve(roots.projectRoot), ...PROJECT_TOOLS_SUBDIR);
}

export interface IToolEntry {
  readonly name: string;
  readonly scope: ToolScope;
  readonly folder: string;
  /** The tool, or null when the folder did not load. */
  readonly tool: ToolRead | null;
  readonly error: string | null;
}

export interface IToolListing {
  readonly tools: readonly IToolEntry[];
  readonly warnings: readonly string[];
}

function readScope(scope: ToolScope, dir: string): IToolEntry[] {
  if (!existsSync(dir)) {
    return [];
  }
  const entries: IToolEntry[] = [];
  for (const dirent of readdirSync(dir, { withFileTypes: true })) {
    if (!dirent.isDirectory() || dirent.name.startsWith(".")) {
      continue;
    }
    const folder = join(dir, dirent.name);
    try {
      const tool = readToolFolder(folder);
      if (tool.manifest.name !== dirent.name) {
        throw new Error(`the manifest names the tool "${tool.manifest.name}", not "${dirent.name}"`);
      }
      entries.push({ name: dirent.name, scope, folder, tool, error: null });
    } catch (error) {
      entries.push({ name: dirent.name, scope, folder, tool: null, error: error instanceof Error ? error.message : String(error) });
    }
  }
  return entries;
}

/** Both scopes through the real loader. A project tool of the same name wins; the shadowed user tool is named in a warning. Never throws. */
export function listTools(roots: IToolRoots): IToolListing {
  const warnings: string[] = [];
  const byName = new Map<string, IToolEntry>();
  for (const entry of readScope(ToolScope.user, toolsDirOf(ToolScope.user, roots))) {
    byName.set(entry.name, entry);
  }
  if (roots.projectRoot !== null) {
    for (const entry of readScope(ToolScope.project, toolsDirOf(ToolScope.project, roots))) {
      if (byName.has(entry.name)) {
        warnings.push(`the project tool "${entry.name}" shadows the user tool of the same name`);
      }
      byName.set(entry.name, entry);
    }
  }
  return { tools: [...byName.values()].sort((a, b) => (a.name < b.name ? -1 : 1)), warnings };
}
