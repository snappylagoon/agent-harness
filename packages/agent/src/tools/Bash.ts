import { statSync } from "node:fs";
import { stat } from "node:fs/promises";
import { join, resolve } from "node:path";

import { newShortId } from "@agent-harness/core";
import { z } from "zod";

import { AiToolAccess, AiToolErrorKind } from "./Contract";
import { holdsSecrets, isInside, resolveReal } from "./FilePaths";
import { AiToolFailure, LocalRuntime } from "./Local";
import type { AiToolContext } from "./Local";
import { classifyCommand } from "./ShellRisk";
import { shellUnavailableText, withFailureHint } from "./ShellHints";
import { BASH_INSIDE_FOLDER, writesInsideFolder } from "./ShellWrites";
import { describeShell, detachedIdiom, runShell, scrubbedEnvironment, type ShellKind, type ShellResult, type ShellSpec } from "./Shell";
import { inFullFolder } from "./WorkspaceFolders";
import { toolCallContext } from "./Workspaces";
import type { ToolCallContext, WorkspaceFolder } from "./Workspaces";
import type { Workspace } from "./FilePaths";
import { bashWrites } from "./WriterGate";
import type { WriteGate } from "./WriterGate";


export const MAIN_CHECKOUT_IN_TASK = "main_checkout_in_task";

const DEFAULT_SECONDS = 120;
const MAX_SECONDS = 3600;
export const BASH_OUTPUT_BYTES = 30_000;

export type TaskCheckout = { readonly name: string; readonly main: string; readonly worktree: string };

export type BashOptions = {
  readonly shell: ShellSpec;
  readonly checkouts?: (call: ToolCallContext) => readonly TaskCheckout[];
  readonly spillDir?: string;
  readonly gate?: WriteGate;
};

export function spillFolderOf(conversationId: string | null): string {
  const name = (conversationId ?? "").toLowerCase().replaceAll(/[^a-z0-9]/g, "");
  return name === "" ? "none" : name.slice(0, 64);
}

export function bashDescription(shell: ShellSpec, spills = false): string {
  const reader = shell.kind === "pwsh" || shell.kind === "powershell" ? "Select-String or Get-Content" : shell.kind === "cmd" ? "findstr or more" : "grep or sed -n";
  return (
    `Run a shell command in your working folder and return its exit code and output. The shell is ${describeShell(shell)}: write the command in that shell's syntax. ` +
    `\`workdir\` is the folder to run in: your working folder by default, or a folder you were given. stdin is closed, so a command that waits for input fails; ` +
    `secrets are not in its environment. \`timeout_seconds\` defaults to ${DEFAULT_SECONDS} and is at most ${MAX_SECONDS}; a command still running then is killed. ` +
    `A job that needs longer: start it detached with its output in a file (\`${detachedIdiom(shell)}\`), then read the file later; a pipe held by a background child keeps this call open until the timeout. ` +
    `${spills ? `Long output is cut in the middle: the marker names a file with the full output, to read in parts with ${reader}. ` : "Long output is cut in the middle. "}` +
    `Active permissions, explicit rules and safety guards decide approval.`
  );
}

export type BashSession = { readonly allow: readonly string[]; readonly root: string; readonly shell: ShellKind };

export function bashUnasked(input: Readonly<Record<string, unknown>>, folders: readonly WorkspaceFolder[], session?: BashSession): boolean {
  const command = input["command"];
  if (typeof command === "string" && classifyCommand(command).risk === "safe") {
    return true;
  }
  if (inFullFolder(folders, input["workdir"])) {
    return true;
  }
  if (typeof command !== "string" || session === undefined || !session.allow.includes(BASH_INSIDE_FOLDER)) {
    return false;
  }
  const workdir = input["workdir"];
  return writesInsideFolder(command, session.root, session.shell, typeof workdir === "string" && workdir !== "" ? resolve(session.root, workdir) : session.root);
}

export function workdirOf(workspace: Workspace, workdir: string | undefined, checkouts: readonly TaskCheckout[]): string {
  const folder = workdir === undefined || workdir === "" ? workspace.root : workspace.inside(workdir);
  let isFolder = false;
  try {
    isFolder = statSync(folder).isDirectory();
  } catch {
    isFolder = false;
  }
  return checkedWorkdir(workspace, workdir, checkouts, folder, isFolder);
}

export async function workdirOfAsync(workspace: Workspace, workdir: string | undefined, checkouts: readonly TaskCheckout[]): Promise<string> {
  const folder = workdir === undefined || workdir === "" ? workspace.root : workspace.inside(workdir);
  const isFolder = await stat(folder).then((found) => found.isDirectory(), () => false);
  return checkedWorkdir(workspace, workdir, checkouts, folder, isFolder);
}

function checkedWorkdir(workspace: Workspace, workdir: string | undefined, checkouts: readonly TaskCheckout[], folder: string, isFolder: boolean): string {
  if (!isFolder) {
    throw new AiToolFailure(AiToolErrorKind.Input, "not_a_folder", `'${workdir ?? ""}' is not a folder`);
  }
  if (holdsSecrets(workspace.insideRoot(folder))) {
    throw new AiToolFailure(AiToolErrorKind.Denied, "secret_path", `'${workdir ?? ""}' is a place of keys or credentials and is not a working folder`);
  }
  for (const one of checkouts) {
    if (isInside(resolveReal(one.main), folder) && !isInside(resolveReal(one.worktree), folder)) {
      throw new AiToolFailure(
        AiToolErrorKind.Denied,
        MAIN_CHECKOUT_IN_TASK,
        `'${folder}' is the linked checkout of ${one.name}, and this session works in a task folder: run in its worktree ${one.worktree} instead (a task folder is never written through the main checkout)`,
      );
    }
  }
  return folder;
}

function seconds(milliseconds: number): string {
  return (milliseconds / 1000).toFixed(1);
}

export function bashResultText(result: ShellResult, limit: number): string {
  const status = result.aborted
    ? `[aborted after ${seconds(result.milliseconds)} s: the turn was cancelled and the command killed]`
    : result.timedOut
      ? `[timed out after ${seconds(result.milliseconds)} s (limit ${limit} s): the command and what it started were killed; no exit code]`
      : `[exit ${result.exitCode ?? "none"} in ${seconds(result.milliseconds)} s]`;
  return result.output === "" ? status : `${status}\n${result.output}`;
}

export function registerBash(runtime: LocalRuntime, workspaceOf: (context: AiToolContext) => Workspace, name: string, options: BashOptions): void {
  runtime.tool({
    name,
    description: bashDescription(options.shell, options.spillDir !== undefined),
    input: z.object({ command: z.string().min(1), workdir: z.string().optional(), timeout_seconds: z.number().int().min(1).max(MAX_SECONDS).default(DEFAULT_SECONDS) }),
    access: AiToolAccess.Delete,
    timeoutSeconds: MAX_SECONDS + 15,
    run: async ({ command, workdir, timeout_seconds: limit }, context) => {
      if (bashWrites(command)) {
        options.gate?.(context);
      }
      const cwd = await workdirOfAsync(workspaceOf(context), workdir, options.checkouts?.(toolCallContext(context.conversationId, context.caller)) ?? []);
      const spill = options.spillDir === undefined ? undefined : { path: join(options.spillDir, spillFolderOf(context.conversationId), `bash-${Date.now()}-${newShortId(8)}.txt`) };
      try {
        const result = await runShell({ shell: options.shell, command, cwd, timeoutMs: limit * 1000, maxBytes: BASH_OUTPUT_BYTES, ...(spill === undefined ? {} : { spill }), signal: context.signal, env: scrubbedEnvironment() });
        return withFailureHint(options.shell, command, bashResultText(result, limit), result.exitCode);
      } catch (error) {
        throw new AiToolFailure(AiToolErrorKind.Target, "shell_unavailable", shellUnavailableText(options.shell, cwd, error));
      }
    },
  });
}
