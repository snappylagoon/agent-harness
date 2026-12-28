import type { BuiltinTool } from "@agent-harness/plugin-sdk";
import { getToolBindings } from "./HostBindings";
import { join, resolve } from "node:path";

import { definePlugin, liveClock, PluginCapability } from "@agent-harness/plugin-sdk";

import type { AgentTerminalPort, ProcessListener, TaskCheckout, ToolCallContext, WorkspaceFolder } from "@agent-harness/plugin-sdk";
import { registerRuntime } from "./Runtime";

export interface IBuiltinToolsOptions {
  readonly root?: string;
  readonly workspaces?: string | { readonly base: string };
  readonly foldersFile?: string;
  readonly sessionFolder?: (context: ToolCallContext) => string | undefined;
  readonly sessionFolders?: (context: ToolCallContext) => readonly WorkspaceFolder[];
  readonly projectBound?: (context: ToolCallContext) => boolean;
  readonly sessionCheckouts?: (context: ToolCallContext) => readonly TaskCheckout[];
  readonly sessionWriteRefusal?: (context: ToolCallContext) => string | null;
  readonly spillDir?: string;
  readonly processListener?: ProcessListener;
  readonly terminals?: (context: ToolCallContext) => AgentTerminalPort | null;
  readonly tools?: readonly BuiltinTool[];
  readonly hosts?: readonly string[];
  readonly maxChars?: number;
  /** The shell `bash` runs on Windows: a `ShellKind` value (`git_bash`, `pwsh`, `powershell`, `cmd`). Default: Git Bash when installed, then pwsh, powershell, cmd; the environment variable `AGENT_HARNESS_SHELL` is read when this is unset. */
  readonly shell?: string;
  readonly prefix?: string;
}

export default definePlugin<IBuiltinToolsOptions>({
  name: "tools-builtin",
  inject: ["tools"],
  capabilities: [PluginCapability.ContributeTools],
  async apply(ctx, options) {
    const { BuiltinTool, DEFAULT_BUILTIN_TOOLS, FOLDER_TOOLS, WORKSPACES_ENV, bashUnasked, terminalRunUnasked, terminalSendUnasked, builtinTools, chooseShell, describeShell, inFullFolder, isShellKind, ShellKind, sessionReach, sessionWorkspaces, toolCallContext } = getToolBindings();
    const given = typeof options.workspaces === "string" ? options.workspaces : options.workspaces?.base;
    const resolver = sessionWorkspaces({ option: given, env: process.env[WORKSPACES_ENV], fallback: join(process.cwd(), "workspaces"), ...(options.sessionFolder === undefined ? {} : { folder: options.sessionFolder }) });
    const foldersOf = (context?: ToolCallContext): readonly WorkspaceFolder[] => {
      if (context === undefined) {
        return sessionReach(undefined);
      }
      const own = options.sessionFolders?.(context) ?? [];
      return sessionReach({ projectBound: options.projectBound?.(context) === true, projectFolders: own, chatList: own, projectFoldersEnabled: false, chatProjectRepos: [] });
    };
    const withFolders = options.sessionFolders !== undefined;
    const serving = options.tools ?? DEFAULT_BUILTIN_TOOLS;
    if (options.shell !== undefined && !isShellKind(options.shell)) {
      throw new Error(`tools-builtin: shell "${options.shell}" is not one of ${Object.values(ShellKind).join(", ")}`);
    }
    const shell = serving.includes(BuiltinTool.Bash) ? chooseShell(undefined, options.shell) : null;
    const runtime = builtinTools(options.root ?? resolver, {
      clock: liveClock(ctx),
      ...(withFolders ? { folders: foldersOf } : {}),
      ...(shell === null ? {} : { shell }),
      ...(options.sessionCheckouts === undefined ? {} : { checkouts: options.sessionCheckouts }),
      ...(options.sessionWriteRefusal === undefined ? {} : { writeRefusal: options.sessionWriteRefusal }),
      ...(options.spillDir === undefined ? {} : { spillDir: options.spillDir }),
      ...(options.processListener === undefined ? {} : { processListener: options.processListener }),
      ...(options.terminals === undefined ? {} : { terminals: options.terminals }),
      ...(options.tools === undefined ? {} : { tools: options.tools }),
      ...(options.hosts === undefined ? {} : { hosts: options.hosts }),
      ...(options.maxChars === undefined ? {} : { maxChars: options.maxChars }),
    });
    const folder = (where: { readonly conversationId: string | null }): string =>
      options.root === undefined ? resolver(toolCallContext(where.conversationId)) : resolve(options.root);
    const writes: readonly string[] = [BuiltinTool.FileWrite];
    const moves: readonly string[] = [BuiltinTool.MoveFile];
    type Session = { readonly allow: readonly string[]; readonly conversationId: string | null };
    const reach = (session?: Session): readonly WorkspaceFolder[] => foldersOf(session === undefined ? undefined : toolCallContext(session.conversationId));
    await registerRuntime(ctx, runtime, options.prefix, (tool) => ({
      ...(shell !== null && tool === BuiltinTool.Bash ? { shell: describeShell(shell), unasked: (input: Readonly<Record<string, unknown>>, session?: Session) => bashUnasked(input, reach(session), session === undefined ? undefined : { allow: session.allow, root: folder(session), shell: shell.kind }) } : {}),
      ...(tool === BuiltinTool.TerminalSend ? { unasked: terminalSendUnasked } : {}),
      ...(tool === BuiltinTool.TerminalRun ? { unasked: terminalRunUnasked } : {}),
      ...(FOLDER_TOOLS.includes(tool as BuiltinTool) ? { workspace: folder, ...(withFolders ? { folders: (where?: { readonly conversationId: string | null }) => foldersOf(where === undefined ? undefined : toolCallContext(where.conversationId)) } : {}) } : {}),
      ...(withFolders && writes.includes(tool) ? { unasked: (input: Readonly<Record<string, unknown>>, session?: Session) => inFullFolder(reach(session), input["path"]) } : {}),
      ...(withFolders && moves.includes(tool) ? { unasked: (input: Readonly<Record<string, unknown>>, session?: Session) => inFullFolder(reach(session), input["from"]) && inFullFolder(reach(session), input["to"]) } : {}),
    }));
  },
});
