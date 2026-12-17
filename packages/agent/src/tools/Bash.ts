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

/**
 * The `bash` tool: one command in the platform's shell, in the session's working folder (`Shell.ts` says which shell and how it runs).
 *
 *     bash(command, workdir?, timeout_seconds?)      -> "[exit 0 in 0.4 s]" and the output
 *
 * `workdir` is a folder: the working folder by default, or a folder a person gave, or a repo of the session's project (the same folders the file
 * tools reach; anything else is `outside_root`, a place of keys is `secret_path`). A command that fails is not a failed call: the result is the exit
 * code and the output, which the model reads. A timeout (default 120 s, at most 3600 s) or a cancelled turn kills the whole process tree and says so.
 *
 * **It is not path-guarded, and it is not a sandbox.** The folder guard stops the cwd, not the command: a shell can read and write any path the
 * process can, and `cd ..` is a command. What stands between a command and the machine is the approval (`classifyCommand`: read-only commands run unasked,
 * the rest ask, except in the retired "Accept edits" mode (the `bash:inside_folder` allow rule): a command whose every write is inside the session's folder, `ShellWrites.ts`), the command rules (`denyCommands`), the environment without secrets, and the folder a call starts in.
 */

/** The code of the refusal of a `workdir` in the linked checkout of a repo the session's task folder holds. */
export const MAIN_CHECKOUT_IN_TASK = "main_checkout_in_task";

const DEFAULT_SECONDS = 120;
const MAX_SECONDS = 3600;
/** How much of a command's output is kept: the head and the tail, the middle is cut. */
export const BASH_OUTPUT_BYTES = 30_000;

/** A repo of a project that has a task folder in this session: the linked checkout (not to be written while the task folder is in use) and the worktree to use. */
export type TaskCheckout = { readonly name: string; readonly main: string; readonly worktree: string };

export type BashOptions = {
  readonly shell: ShellSpec;
  /** The task folders' checkouts of the call's session (`ProjectBinding.ts`); a `workdir` in one of the linked checkouts is refused. */
  readonly checkouts?: (call: ToolCallContext) => readonly TaskCheckout[];
  /** The folder that keeps the whole output of a cut command, one folder per session (`spillFolderOf`); without it a cut output is only cut. */
  readonly spillDir?: string;
  /** The one-writer check (`WriterGate.ts`): a command that writes is refused when another session is the writer of the task folder. */
  readonly gate?: WriteGate;
};

/** The folder name of a session's spill files: the id reduced to letters and digits (a session id with or without dashes is the same folder), `none` without a session. */
export function spillFolderOf(conversationId: string | null): string {
  const name = (conversationId ?? "").toLowerCase().replaceAll(/[^a-z0-9]/g, "");
  return name === "" ? "none" : name.slice(0, 64);
}

/** The description the model reads: the real shell and OS, so it writes the right dialect. */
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

/** What the third rule of `bashUnasked` needs: the run's `allow` rules, the session's folder (the root writes must stay in) and the shell's kind. */
export type BashSession = { readonly allow: readonly string[]; readonly root: string; readonly shell: ShellKind };

/**
 * Whether a call with this input needs no asking though the tool normally asks: a read-only command, or any command whose `workdir` is in a folder
 * given with full access, or (the "Accept edits" mode, `allow` holds `BASH_INSIDE_FOLDER`) a command whose every write stays in the session's folder
 * (`writesInsideFolder`; a `workdir` outside it, or a command that is not plainly that, asks). (A command that names a place of secrets is forced to a
 * person by the built-in hook `builtin:secret_path_guard`, whatever this says.)
 */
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

/** The folder a call runs in (real, inside the allowed folders), or an `AiToolFailure` naming why not. */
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

/** `workdirOf` without the blocking `stat`: what `bash` uses, so a slow disk does not stall the host. */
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

/** What the model reads of a finished command: a status line, then the output. */
export function bashResultText(result: ShellResult, limit: number): string {
  const status = result.aborted
    ? `[aborted after ${seconds(result.milliseconds)} s: the turn was cancelled and the command killed]`
    : result.timedOut
      ? `[timed out after ${seconds(result.milliseconds)} s (limit ${limit} s): the command and what it started were killed; no exit code]`
      : `[exit ${result.exitCode ?? "none"} in ${seconds(result.milliseconds)} s]`;
  return result.output === "" ? status : `${status}\n${result.output}`;
}

/** Register `bash` on `runtime`; `workspaceOf` is the folder guard of a call (`Builtin.ts`). */
export function registerBash(runtime: LocalRuntime, workspaceOf: (context: AiToolContext) => Workspace, name: string, options: BashOptions): void {
  runtime.tool({
    name,
    description: bashDescription(options.shell, options.spillDir !== undefined),
    input: z.object({ command: z.string().min(1), workdir: z.string().optional(), timeout_seconds: z.number().int().min(1).max(MAX_SECONDS).default(DEFAULT_SECONDS) }),
    // it can change anything: a person approves each call, except what `bashUnasked` lets through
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
