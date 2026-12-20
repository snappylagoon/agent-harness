import { win32, posix } from "node:path";

import { AiErrorCode, TerminalCwdSource } from "@agent-harness/core";

import { TerminalError } from "./Errors";


export type CwdInput = { readonly cwd?: string; readonly sessionId?: string; readonly projectId?: string };

export type CwdDeps = {
  readonly platform: NodeJS.Platform;
  readonly sessionFolder: (sessionId: string) => Promise<string | null>;
  readonly projectFolder: (input: { readonly sessionId?: string; readonly projectId?: string }) => Promise<string | null>;
  readonly sessionFolders: (sessionId: string | undefined) => Promise<readonly string[]>;
  readonly workspacesBase: string;
  readonly ensureFolder: (path: string) => void;
};

export type TerminalCwd = { readonly cwd: string; readonly source: TerminalCwdSource };

export function comparablePath(path: string, platform: NodeJS.Platform): string {
  if (platform !== "win32") {
    return posix.resolve(path);
  }
  const unprefixed = path.replace(/^\\\\\?\\UNC\\/i, "\\\\").replace(/^\\\\\?\\/, "");
  const resolved = win32.resolve(unprefixed);
  return (resolved.length > 3 ? resolved.replace(/\\+$/, "") : resolved).toLowerCase();
}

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
