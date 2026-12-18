import { win32, posix } from "node:path";

import { AiErrorCode, TerminalCwdSource } from "@agent-harness/core";

import { TerminalError } from "./Errors";

/**
 * The working folder of a terminal, decided in ONE function (docs/specs/DOCK_WORKSPACE_PLAN.md, 5.8). The page may name a session, a project or an
 * explicit folder; an explicit folder is accepted only when it is a granted root or inside one. Otherwise, in this order:
 *
 * 1. the chat's working folder (`sessionWorkspace`), source `session`;
 * 2. the project's folder (of the session, else the `project_id` given), source `project`;
 * 3. the "target root": the first folder the session reaches (none without a session), else the workspaces base (`Documents/Agent Harness` unless the host is
 *    told another), source `default`.
 *
 * The granted roots are the chat's folder, the project's folder, the folders the session reaches and the workspaces base. A project session reaches its
 * own repos only, so it does not accept a folder of a chat's list. The folder is made when it is
 * missing; what is there and is not a folder is `terminal_cwd_invalid`.
 */

export type CwdInput = { readonly cwd?: string; readonly sessionId?: string; readonly projectId?: string };

/** What the decision reads of the host. */
export type CwdDeps = {
  readonly platform: NodeJS.Platform;
  /** The folder of the chat, or null when it has none. */
  readonly sessionFolder: (sessionId: string) => Promise<string | null>;
  /** The folder of the project (of the chat when `sessionId` is given, else the project itself), or null. */
  readonly projectFolder: (input: { readonly sessionId?: string; readonly projectId?: string }) => Promise<string | null>;
  /** The folders the session reaches (a chat's list, a project session's repos); none without a session: the library is never a fallback. */
  readonly sessionFolders: (sessionId: string | undefined) => Promise<readonly string[]>;
  readonly workspacesBase: string;
  /** Make the folder (and its parents) when it is missing; throws when something that is not a folder is there. */
  readonly ensureFolder: (path: string) => void;
};

export type TerminalCwd = { readonly cwd: string; readonly source: TerminalCwdSource };

/** A path as it is compared: separators, `\\?\` long-path prefixes, dots and the trailing separator removed; case folded on Windows. */
export function comparablePath(path: string, platform: NodeJS.Platform): string {
  if (platform !== "win32") {
    return posix.resolve(path);
  }
  const unprefixed = path.replace(/^\\\\\?\\UNC\\/i, "\\\\").replace(/^\\\\\?\\/, "");
  const resolved = win32.resolve(unprefixed);
  return (resolved.length > 3 ? resolved.replace(/\\+$/, "") : resolved).toLowerCase();
}

/** Whether `path` is `root` or inside it. */
export function isInside(path: string, root: string, platform: NodeJS.Platform): boolean {
  const a = comparablePath(path, platform);
  const b = comparablePath(root, platform);
  const separator = platform === "win32" ? "\\" : "/";
  return a === b || a.startsWith(b.endsWith(separator) ? b : `${b}${separator}`);
}

const isAbsolute = (path: string, platform: NodeJS.Platform): boolean => (platform === "win32" ? win32.isAbsolute(path) : posix.isAbsolute(path));

export async function resolveTerminalCwd(input: CwdInput, deps: CwdDeps): Promise<TerminalCwd> {
  const { platform } = deps;
  const session = input.sessionId === undefined ? null : await deps.sessionFolder(input.sessionId);
  const project = await deps.projectFolder({ ...(input.sessionId === undefined ? {} : { sessionId: input.sessionId }), ...(input.projectId === undefined ? {} : { projectId: input.projectId }) });
  const given = await deps.sessionFolders(input.sessionId);
  let chosen: TerminalCwd;
  if (input.cwd !== undefined) {
    const granted = [session, project, ...given, deps.workspacesBase].filter((root): root is string => root !== null && root !== "");
    if (!isAbsolute(input.cwd, platform) || !granted.some((root) => isInside(input.cwd as string, root, platform))) {
      throw new TerminalError(AiErrorCode.TerminalCwdInvalid, "the folder is not one the terminal may start in: name a folder of the chat, the project or one the session reaches", { cwd: input.cwd });
    }
    chosen = { cwd: input.cwd, source: TerminalCwdSource.Explicit };
  } else if (session !== null) {
    chosen = { cwd: session, source: TerminalCwdSource.Session };
  } else if (project !== null) {
    chosen = { cwd: project, source: TerminalCwdSource.Project };
  } else {
    chosen = { cwd: given[0] ?? deps.workspacesBase, source: TerminalCwdSource.Default };
  }
  try {
    deps.ensureFolder(chosen.cwd);
  } catch (error) {
    throw new TerminalError(AiErrorCode.TerminalCwdInvalid, `the folder cannot be used: ${error instanceof Error ? error.message : String(error)}`, { cwd: chosen.cwd });
  }
  return chosen;
}
