import { join, resolve } from "node:path";

import { definePlugin, liveClock, PluginCapability } from "@agent-harness/kernel";

import { BuiltinTool, DEFAULT_BUILTIN_TOOLS, FOLDER_TOOLS, WORKSPACES_ENV, bashUnasked, terminalRunUnasked, terminalSendUnasked, builtinTools, chooseShell, describeShell, inFullFolder, sessionWorkspaces, toolCallContext, workspaceFolderStore } from "@agent-harness/agent";
import type { AgentTerminalPort, TaskCheckout, ToolCallContext, WorkspaceFolder } from "@agent-harness/agent";
import { registerRuntime } from "@agent-harness/plugin-tools/Runtime";

export interface IBuiltinToolsOptions {
  /**
   * A fixed folder every session's file tools are confined to (the library's form: nothing is created, one folder for all).
   * Left out, each session works in its own folder under `workspaces`.
   */
  readonly root?: string;
  /**
   * The base folder of the sessions' working folders: `<base>/<session id>`, made on the first tool call that needs it. A folder, or
   * `{ base }`. Left out: the environment variable `AGENT_HARNESS_WORKSPACES_DIR`, else `workspaces` in the working directory
   * (the data folder of a program that runs there). Ignored when `root` is given.
   */
  readonly workspaces?: string | { readonly base: string };
  /**
   * The file that lists the folders a person gave the file tools besides each session's own (`{ folders: [{ path, access }] }`, kept by the host:
   * `workspaceFolderStore`). Read on every call, so a folder given now is there for the next one. A write in a folder given with `full` access
   * is not asked about. Left out: only the session's own folder (and `root`).
   */
  readonly foldersFile?: string;
  /**
   * The session's own working folder, used as the folder itself (a bound project's folder): an absolute path, or undefined for
   * `<base>/<session id>`. Set programmatically by the host, not from yaml.
   */
  readonly sessionFolder?: (context: ToolCallContext) => string | undefined;
  /**
   * The folders a session may reach besides its own and the given ones (a bound project's repos, with their access). Set
   * programmatically by the host, not from yaml; an entry of the session wins over a given folder of the same path.
   */
  readonly sessionFolders?: (context: ToolCallContext) => readonly WorkspaceFolder[];
  /**
   * Whether the session of a call is bound to a project. Such a session reaches only `sessionFolders` (its project's repos and reference
   * folders), never the folders given for chats, and the unasked checks read the same list. Set programmatically by the host, not from yaml.
   */
  readonly projectBound?: (context: ToolCallContext) => boolean;
  /**
   * The task folders' checkouts of a session (a bound project's repos that have a worktree in the session's task folder): `bash` refuses a
   * `workdir` in a linked checkout of one of them. Set programmatically by the host, not from yaml.
   */
  readonly sessionCheckouts?: (context: ToolCallContext) => readonly TaskCheckout[];
  /** The one-writer hook: the writer session id when the call's session must not write in its task folder, else null. Set programmatically by the host. */
  readonly sessionWriteRefusal?: (context: ToolCallContext) => string | null;
  /** The folder that keeps the whole output of a `bash` command whose output was cut (`<spillDir>/<session>/`). Set by the host (`toolOutputDir`). */
  readonly spillDir?: string;
  /**
   * The terminal tools' port for a session (`AgentTerminalPort`, bound to the session and its caller; null when terminals are off): the host's
   * `agentTerminals`. Set programmatically by the host, not from yaml. Left out, the terminal tools are not served.
   */
  readonly terminals?: (context: ToolCallContext) => AgentTerminalPort | null;
  /**
   * Which built-in tools to serve. Default: `bash` only. The file tools (file_read, file_write, move_file, grep, glob),
   * http_get and current_time are served only when listed, and so are the process tools (process_start, process_stop, process_list,
   * process_status), log_read, the candidate tools (candidate_start, candidate_stop, candidate_status,
   * candidate_logs, candidate_call, candidate_view) and the terminal tools (terminal_open, terminal_list, terminal_read, terminal_send,
   * terminal_wait, terminal_run; they need `terminals`, which the host gives when terminals are on).
   */
  readonly tools?: readonly BuiltinTool[];
  /** Hosts `http_get` may reach. */
  readonly hosts?: readonly string[];
  readonly maxChars?: number;
  /** Prefix for the registry ids (`fs_` gives `fs_file_read`). */
  readonly prefix?: string;
}

/**
 * Plugin `tools-builtin`: `bash` (`builtinTools`), and, when listed in `tools`, file_read, file_write, move_file, grep, glob,
 * http_get and `current_time`. `current_time` follows the `clock` seam live (`liveClock`): a clock plugin swapped later changes what it reports,
 * with no re-apply; with no clock mounted it reads the system time.
 *
 * `bash` and the file tools work in a folder per session (`<base>/<session id>`), which the host tells the model (the `workspace` piece of the
 * system text) and the session's owner (`sessions.workspace.get`). The hook for a per-session base is `sessionWorkspaces({ override })`
 * (`agent/tools/Workspaces.ts`); no session setting feeds it yet.
 */
export default definePlugin<IBuiltinToolsOptions>({
  name: "tools-builtin",
  inject: ["tools"],
  capabilities: [PluginCapability.ContributeTools],
  async apply(ctx, options) {
    const given = typeof options.workspaces === "string" ? options.workspaces : options.workspaces?.base;
    const resolver = sessionWorkspaces({ option: given, env: process.env[WORKSPACES_ENV], fallback: join(process.cwd(), "workspaces"), ...(options.sessionFolder === undefined ? {} : { folder: options.sessionFolder }) });
    const store = options.foldersFile === undefined ? null : workspaceFolderStore(options.foldersFile);
    // the given folders plus the session's own, de-duplicated by path (the session's entry wins)
    const foldersOf = (context?: ToolCallContext): readonly WorkspaceFolder[] => {
      const own = context === undefined ? [] : (options.sessionFolders?.(context) ?? []);
      if (context !== undefined && options.projectBound?.(context) === true) {
        return own;
      }
      const paths = new Set(own.map((folder) => resolve(folder.path)));
      return [...own, ...(store?.list() ?? []).filter((folder) => !paths.has(resolve(folder.path)))];
    };
    const withFolders = store !== null || options.sessionFolders !== undefined;
    const serving = options.tools ?? DEFAULT_BUILTIN_TOOLS;
    const shell = serving.includes(BuiltinTool.Bash) ? chooseShell() : null;
    const runtime = builtinTools(options.root ?? resolver, {
      clock: liveClock(ctx),
      ...(withFolders ? { folders: foldersOf } : {}),
      ...(shell === null ? {} : { shell }),
      ...(options.sessionCheckouts === undefined ? {} : { checkouts: options.sessionCheckouts }),
      ...(options.sessionWriteRefusal === undefined ? {} : { writeRefusal: options.sessionWriteRefusal }),
      ...(options.spillDir === undefined ? {} : { spillDir: options.spillDir }),
      ...(options.terminals === undefined ? {} : { terminals: options.terminals }),
      ...(options.tools === undefined ? {} : { tools: options.tools }),
      ...(options.hosts === undefined ? {} : { hosts: options.hosts }),
      ...(options.maxChars === undefined ? {} : { maxChars: options.maxChars }),
    });
    const folder = (where: { readonly conversationId: string | null }): string =>
      options.root === undefined ? resolver(toolCallContext(where.conversationId)) : resolve(options.root);
    const writes: readonly string[] = [BuiltinTool.FileWrite];
    // a move is unasked only when both ends are in a folder given with full access
    const moves: readonly string[] = [BuiltinTool.MoveFile];
    type Session = { readonly allow: readonly string[]; readonly conversationId: string | null };
    // the folders the call's session reaches: a project-bound session has not the chat list
    const reach = (session?: Session): readonly WorkspaceFolder[] => foldersOf(session === undefined ? undefined : toolCallContext(session.conversationId));
    await registerRuntime(ctx, runtime, options.prefix, (tool) => ({
      ...(shell !== null && tool === BuiltinTool.Bash ? { shell: describeShell(shell), unasked: (input: Readonly<Record<string, unknown>>, session?: Session) => bashUnasked(input, reach(session), session === undefined ? undefined : { allow: session.allow, root: folder(session), shell: shell.kind }) } : {}),
      ...(tool === BuiltinTool.TerminalSend ? { unasked: terminalSendUnasked } : {}),
      ...(tool === BuiltinTool.TerminalRun ? { unasked: terminalRunUnasked } : {}),
      ...(FOLDER_TOOLS.includes(tool as BuiltinTool) ? { workspace: folder, ...(withFolders ? { folders: (where?: { readonly conversationId: string | null }) => foldersOf(where === undefined ? undefined : toolCallContext(where.conversationId)) } : {}) } : {}),
      ...(store !== null && writes.includes(tool) ? { unasked: (input: Readonly<Record<string, unknown>>, session?: Session) => inFullFolder(reach(session), input["path"]) } : {}),
      ...(store !== null && moves.includes(tool) ? { unasked: (input: Readonly<Record<string, unknown>>, session?: Session) => inFullFolder(reach(session), input["from"]) && inFullFolder(reach(session), input["to"]) } : {}),
    }));
  },
});
