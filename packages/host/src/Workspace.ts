import type { IKernel, IPluginRowInput } from "@agent-harness/kernel";
import { NoteName } from "./NoteName";
import { AiSkillSchema } from "@agent-harness/agent";
import type { AgentTerminalPort, AiSkill, AiTurnNote, TaskCheckout, ToolCallContext, WorkspaceFolder } from "@agent-harness/agent";


export const WORKSPACE_PART = "workspace";

const BUILTIN_TOOLS_MODULE = "@agent-harness/plugin-tools/Builtin";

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

export type GivenFolder = { readonly path: string; readonly access: "ask" | "full" };

export const FOLDERS_NOTE = NoteName.Folders;

export function workspaceNote(path: string, project = false, shell: string | null = null): string {
  if (shell !== null) {
    const where = project ? `the folder of the project you work in: the note named "project" lists the project's repos, which you can also use as a \`workdir\`` : "your own for this session";
    return `Your working folder is ${path} (${where}). Commands run there (shell: ${shell}). Folders you may also use are the ones a note named "${FOLDERS_NOTE}" gives you (the latest such note in the conversation is the list)${project ? " and the project's repos" : ""}, as the \`workdir\` of a command; a \`workdir\` outside these folders is refused.`.replaceAll("$", "$");
  }
  const own = project ? `Your working folder for this session is ${path}, the folder of the project you work in: the note named "project" lists the project's repos, which you can also reach by absolute path.` : `Your working folder for this session is ${path}.`;
  return `${own} File tools take paths relative to it. Outside it you can reach only the folders a note named "${FOLDERS_NOTE}" gives you (the latest such note in the conversation is the list)${project ? " and the project's repos" : "; with no such note you cannot access anything outside it"}.`.replaceAll("$", "$$$$");
}

export function workspaceSkill(path: string, project = false, shell: string | null = null): AiSkill {
  return AiSkillSchema.parse({ name: WORKSPACE_PART, description: "The session's working folder", template: workspaceNote(path, project, shell), directory: "", loading: "inline" });
}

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

const USER_PROMPTS_DIRECTORY_MODULE = "@agent-harness/plugin-prompts/UserDirectory";

export function rowsWithUserPrompts(rows: readonly IPluginRowInput[], directory: string, migrateFrom?: string): readonly IPluginRowInput[] {
  return rows.map((row) => {
    const options = (row.options ?? {}) as Record<string, unknown>;
    if (row.module !== USER_PROMPTS_DIRECTORY_MODULE || "directory" in options || "directories" in options) {
      return row;
    }
    return { ...row, options: { ...options, directory, ...(migrateFrom === undefined ? {} : { migrateFrom }) } };
  });
}

const PROMPTS_DIRECTORY_MODULE = "@agent-harness/plugin-prompts/Directory";

export function rowsWithPrompts(rows: readonly IPluginRowInput[], directory: string): readonly IPluginRowInput[] {
  return rows.map((row) => {
    const options = (row.options ?? {}) as Record<string, unknown>;
    if (row.module !== PROMPTS_DIRECTORY_MODULE || "directory" in options) {
      return row;
    }
    return { ...row, options: { ...options, directory } };
  });
}

export function rowsWithToolOutput(rows: readonly IPluginRowInput[], dir: string): readonly IPluginRowInput[] {
  return rows.map((row) => {
    const options = (row.options ?? {}) as Record<string, unknown>;
    return row.module !== BUILTIN_TOOLS_MODULE || "spillDir" in options || "root" in options ? row : { ...row, options: { ...options, spillDir: dir } };
  });
}

export function rowsWithFolders(rows: readonly IPluginRowInput[], file: string): readonly IPluginRowInput[] {
  return rows.map((row) => {
    const options = (row.options ?? {}) as Record<string, unknown>;
    if (row.module !== BUILTIN_TOOLS_MODULE || "foldersFile" in options || "root" in options) {
      return row;
    }
    return { ...row, options: { ...options, foldersFile: file } };
  });
}

export type SessionHooks = {
  readonly folderOf: (context: ToolCallContext) => string | undefined;
  readonly foldersOf: (context: ToolCallContext) => readonly WorkspaceFolder[];
  readonly projectBound: (context: ToolCallContext) => boolean;
  readonly checkoutsOf: (context: ToolCallContext) => readonly TaskCheckout[];
  readonly terminalsOf: (context: ToolCallContext) => AgentTerminalPort | null;
  readonly writeRefusalOf: (context: ToolCallContext) => string | null;
};

export function rowsWithSessionHooks(rows: readonly IPluginRowInput[], hooks: SessionHooks): readonly IPluginRowInput[] {
  return rows.map((row) => {
    const options = (row.options ?? {}) as Record<string, unknown>;
    if (row.module !== BUILTIN_TOOLS_MODULE || "sessionFolder" in options || "sessionFolders" in options || "root" in options) {
      return row;
    }
    return { ...row, options: { ...options, sessionFolder: hooks.folderOf, sessionFolders: hooks.foldersOf, projectBound: hooks.projectBound, sessionCheckouts: hooks.checkoutsOf, terminals: hooks.terminalsOf, sessionWriteRefusal: hooks.writeRefusalOf } };
  });
}

export function rowsWithWorkspaces(rows: readonly IPluginRowInput[], base: string): readonly IPluginRowInput[] {
  return rows.map((row) => {
    const options = (row.options ?? {}) as Record<string, unknown>;
    if (row.module !== BUILTIN_TOOLS_MODULE || "workspaces" in options || "root" in options) {
      return row;
    }
    return { ...row, options: { ...options, workspaces: base } };
  });
}
