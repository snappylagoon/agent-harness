import type { IKernel, IPluginRowInput } from "@agent-harness/kernel";
import { NoteName } from "./NoteName";
import { AiSkillSchema } from "@agent-harness/agent";
import type { AgentTerminalPort, AiSkill, AiTurnNote, TaskCheckout, ToolCallContext, WorkspaceFolder } from "@agent-harness/agent";

/**
 * The working folder of a session, as the host sees it: asked of the file tools that are mounted (their registry entries say
 * `workspace`), told to the model, and shown to the session's owner (`workspace`).
 */

/** The name of the system piece that tells the model its folder (the context meter lists it by this name). */
export const WORKSPACE_PART = "workspace";

/** The plugin row whose `workspaces` option a host's `workspaces` option fills. */
const BUILTIN_TOOLS_MODULE = "@agent-harness/plugin-tools/Builtin";

/**
 * The folder the file tools of an agent work in for `sessionId`, or null when none is enabled. `enabled` narrows the tool ids
 * (the agent's own list, the session's); null means every tool mounted. The folder is not made here.
 */
export function sessionWorkspace(root: IKernel["root"], sessionId: string, ...enabled: (readonly string[] | null | undefined)[]): string | null {
  const conversationId = sessionId.replaceAll("-", "");
  for (const id of root.tools.ids()) {
    if (enabled.some((list) => list !== null && list !== undefined && !list.includes(id))) {
      continue;
    }
    const folder = root.tools.get(id)?.workspace;
    if (folder !== undefined) {
      return folder({ conversationId });
    }
  }
  return null;
}

/**
 * The shell of the first enabled tool that runs commands (its entry says `shell`, in words: the real shell and the OS), or null when none is enabled. `enabled`
 * narrows the tool ids as `sessionWorkspace` does.
 */
export function sessionShell(root: IKernel["root"], ...enabled: (readonly string[] | null | undefined)[]): string | null {
  for (const id of root.tools.ids()) {
    if (enabled.some((list) => list !== null && list !== undefined && !list.includes(id))) {
      continue;
    }
    const shell = root.tools.get(id)?.shell;
    if (shell !== undefined) {
      return shell;
    }
  }
  return null;
}

/** A folder a person gave the file tools besides the working folder. */
export type GivenFolder = { readonly path: string; readonly access: "ask" | "full" };

/**
 * The folders given to the file tools for chat sessions, from the first enabled file tool that lists some (the same list for every chat session; a
 * project session is told none: its repos are in the project note). `enabled` narrows the tool ids as `sessionWorkspace` does.
 */
export function sessionFolders(root: IKernel["root"], projectBound: boolean, ...enabled: (readonly string[] | null | undefined)[]): readonly GivenFolder[] {
  for (const id of root.tools.ids()) {
    if (enabled.some((list) => list !== null && list !== undefined && !list.includes(id))) {
      continue;
    }
    const folders = root.tools.get(id)?.folders;
    if (folders !== undefined) {
      return projectBound ? [] : folders();
    }
  }
  return [];
}

/** The name of the turn note that lists the given folders (`<note name="workspace_folders">`). */
export const FOLDERS_NOTE = NoteName.Folders;

/**
 * What the model is told of the session's own folder. The text is a skill's template, so a `$` in a path is doubled. It holds
 * only what is stable for the session: the folders a person gave are one list for every session and change at any time, so
 * they are not here (a change would make every session's request cold) but in a turn note (`foldersNote`).
 */
export function workspaceNote(path: string, project = false, shell: string | null = null): string {
  if (shell !== null) {
    // the shell is the tool: commands run in the folder; a folder outside the allowed ones is refused as a cwd
    const where = project ? `the folder of the project you work in: the note named "project" lists the project's repos, which you can also use as a \`workdir\`` : "your own for this session";
    return `Your working folder is ${path} (${where}). Commands run there (shell: ${shell}). Folders you may also use are the ones a note named "${FOLDERS_NOTE}" gives you (the latest such note in the conversation is the list)${project ? " and the project's repos" : ""}, as the \`workdir\` of a command; a \`workdir\` outside these folders is refused.`.replaceAll("$", "$");
  }
  const own = project ? `Your working folder for this session is ${path}, the folder of the project you work in: the note named "project" lists the project's repos, which you can also reach by absolute path.` : `Your working folder for this session is ${path}.`;
  return `${own} File tools take paths relative to it. Outside it you can reach only the folders a note named "${FOLDERS_NOTE}" gives you (the latest such note in the conversation is the list)${project ? " and the project's repos" : "; with no such note you cannot access anything outside it"}.`.replaceAll("$", "$$$$");
}

/** The system piece `workspace`, an inline skill of that name. */
export function workspaceSkill(path: string, project = false, shell: string | null = null): AiSkill {
  return AiSkillSchema.parse({ name: WORKSPACE_PART, description: "The session's working folder", template: workspaceNote(path, project, shell), directory: "", loading: "inline" });
}

/**
 * The folders given to the file tools, as a turn note (`TurnNote.ts` in the agent: stored in the turn's user message, told on the first turn
 * that has any and whenever the list or an access changes, so earlier turns replay unchanged). No folders is the idle state: nothing is
 * told until a list that was told is taken away.
 */
export function foldersNote(folders: readonly GivenFolder[], shell: string | null = null): AiTurnNote {
  const list = [...folders]
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
    .map((folder) => `${folder.path} (folder access: ${folder.access})`)
    .join("; ");
  return {
    name: FOLDERS_NOTE,
    idle: folders.length === 0,
    text:
      folders.length === 0
        ? "You were given no folders besides your working folder: you cannot access anything outside it. This replaces any earlier list."
        : `Besides your working folder you were given these folders, which you name by absolute path${shell === null ? "" : " (as the workdir of a command)"}: ${list}. Active permissions and explicit rules decide approval; folder access is the fallback, and safety guards still apply. You cannot access anything outside your working folder and these folders. This list replaces any earlier one.`,
  };
}

const COMMANDS_DIRECTORY_MODULE = "@agent-harness/plugin-commands/Directory";

/** `rows` with `directory` as the folder of every commands directory row that names no `directory` or `directories` (the user's folder: `<app data>/commands`). */
export function rowsWithCommands(rows: readonly IPluginRowInput[], directory: string): readonly IPluginRowInput[] {
  return rows.map((row) => {
    const options = (row.options ?? {}) as Record<string, unknown>;
    if (row.module !== COMMANDS_DIRECTORY_MODULE || "directory" in options || "directories" in options) {
      return row;
    }
    return { ...row, options: { ...options, directory } };
  });
}

const PROMPTS_DIRECTORY_MODULE = "@agent-harness/plugin-prompts/Directory";

/** `rows` with `directory` as the folder of every prompts directory row that names no `directory` (the user's folder: `<app data>/prompts`). */
export function rowsWithPrompts(rows: readonly IPluginRowInput[], directory: string): readonly IPluginRowInput[] {
  return rows.map((row) => {
    const options = (row.options ?? {}) as Record<string, unknown>;
    if (row.module !== PROMPTS_DIRECTORY_MODULE || "directory" in options) {
      return row;
    }
    return { ...row, options: { ...options, directory } };
  });
}

/** `rows` with `dir` as the `spillDir` option of every built-in tools row that names neither `spillDir` nor `root` (where `bash` keeps the whole output of a cut command). */
export function rowsWithToolOutput(rows: readonly IPluginRowInput[], dir: string): readonly IPluginRowInput[] {
  return rows.map((row) => {
    const options = (row.options ?? {}) as Record<string, unknown>;
    return row.module !== BUILTIN_TOOLS_MODULE || "spillDir" in options || "root" in options ? row : { ...row, options: { ...options, spillDir: dir } };
  });
}

/** `rows` with `file` as the `foldersFile` option of every built-in tools row that names neither `foldersFile` nor `root` (the list of folders the person gave the file tools). */
export function rowsWithFolders(rows: readonly IPluginRowInput[], file: string): readonly IPluginRowInput[] {
  return rows.map((row) => {
    const options = (row.options ?? {}) as Record<string, unknown>;
    if (row.module !== BUILTIN_TOOLS_MODULE || "foldersFile" in options || "root" in options) {
      return row;
    }
    return { ...row, options: { ...options, foldersFile: file } };
  });
}

/** The hooks that serve a session's project folder and repos to the file tools. */
export type SessionHooks = {
  readonly folderOf: (context: ToolCallContext) => string | undefined;
  readonly foldersOf: (context: ToolCallContext) => readonly WorkspaceFolder[];
  readonly projectBound: (context: ToolCallContext) => boolean;
  readonly checkoutsOf: (context: ToolCallContext) => readonly TaskCheckout[];
  readonly terminalsOf: (context: ToolCallContext) => AgentTerminalPort | null;
  readonly writeRefusalOf: (context: ToolCallContext) => string | null;
};

/** `rows` with the project binding hooks as the `sessionFolder` and `sessionFolders` options of every built-in tools row that names neither them nor `root`. */
export function rowsWithSessionHooks(rows: readonly IPluginRowInput[], hooks: SessionHooks): readonly IPluginRowInput[] {
  return rows.map((row) => {
    const options = (row.options ?? {}) as Record<string, unknown>;
    if (row.module !== BUILTIN_TOOLS_MODULE || "sessionFolder" in options || "sessionFolders" in options || "root" in options) {
      return row;
    }
    return { ...row, options: { ...options, sessionFolder: hooks.folderOf, sessionFolders: hooks.foldersOf, projectBound: hooks.projectBound, sessionCheckouts: hooks.checkoutsOf, terminals: hooks.terminalsOf, sessionWriteRefusal: hooks.writeRefusalOf } };
  });
}

/** `rows` with `base` as the `workspaces` option of every built-in tools row that names neither `workspaces` nor `root`. */
export function rowsWithWorkspaces(rows: readonly IPluginRowInput[], base: string): readonly IPluginRowInput[] {
  return rows.map((row) => {
    const options = (row.options ?? {}) as Record<string, unknown>;
    if (row.module !== BUILTIN_TOOLS_MODULE || "workspaces" in options || "root" in options) {
      return row;
    }
    return { ...row, options: { ...options, workspaces: base } };
  });
}
