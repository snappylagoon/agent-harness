import { TaskFolderErrorReason } from "@agent-harness/protocol/TaskFolderErrorReason";

import { TASK_FOLDER_REASON_MESSAGES } from "./WorkspaceMessages";

/**
 * The form of the Create dialog. The name rules mirror `workspaceFolderName` in packages/sessions (ProjectWorkspaces.ts) and
 * `WORKTREE_PATH_LIMIT_WINDOWS` in plugin-projects. Those files import node modules, so the app keeps this small pure copy.
 * The host stays the judge: it checks the same rules again.
 */
export interface CreateWorkspaceForm {
  readonly name: string;
  /** Selected repo names. */
  readonly repos: readonly string[];
  /** Empty: the host default. */
  readonly base: string;
  readonly includeFolders: boolean;
  readonly sharedDirectories: readonly string[];
  /** Empty: no setup. */
  readonly setup: string;
  readonly approveSetup: boolean;
}

export function initialCreateForm(repoNames: readonly string[]): CreateWorkspaceForm {
  return { name: "", repos: repoNames, base: "", includeFolders: true, sharedDirectories: [], setup: "", approveSetup: false };
}

const NAME_FORBIDDEN = /[\\/:*?"<>|\u0000-\u001f]/;
const WINDOWS_DEVICE_NAME = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;
/** Same as WORKTREE_PATH_LIMIT_WINDOWS: a worktree path over this is refused on Windows. */
export const WORKSPACE_PATH_LIMIT = 240;

export const NAME_RULE_MESSAGES = {
  empty: "Give the task folder a name.",
  edgeSpace: "The name cannot start or end with a space.",
  forbidden: "The name cannot have a path separator or one of : * ? \" < > |",
  dots: "The name cannot have '..' and cannot start or end with a dot.",
  device: "The name cannot be a Windows device name (for example con, nul, com1).",
  tooLong: "The folder path is too long. Use a shorter name.",
} as const;

/** The first broken rule as a message, or null when the name is usable. `taken` are the names that exist. `rootLength` is the length of the project folder path plus a separator, when known. */
export function validateWorkspaceName(name: string, taken: readonly string[], rootLength = 0): string | null {
  if (name.trim() === "") return NAME_RULE_MESSAGES.empty;
  if (name !== name.trim()) return NAME_RULE_MESSAGES.edgeSpace;
  if (NAME_FORBIDDEN.test(name)) return NAME_RULE_MESSAGES.forbidden;
  if (name.includes("..") || name.startsWith(".") || name.endsWith(".")) return NAME_RULE_MESSAGES.dots;
  if (WINDOWS_DEVICE_NAME.test(name)) return NAME_RULE_MESSAGES.device;
  if (taken.some((other) => other.toLowerCase() === name.toLowerCase())) return TASK_FOLDER_REASON_MESSAGES[TaskFolderErrorReason.NameTaken];
  if (rootLength + name.length > WORKSPACE_PATH_LIMIT) return NAME_RULE_MESSAGES.tooLong;
  return null;
}

/** The params of `projects.workspaces.create`. Empty optional fields are left out; all repos selected means the host default. */
export interface CreateWorkspaceParams {
  readonly projectId: string;
  readonly name: string;
  readonly repos?: readonly string[];
  readonly base?: string;
  readonly includeFolders?: boolean;
  readonly sharedDirectories?: readonly string[];
  readonly setup?: string;
}

export function createParams(form: CreateWorkspaceForm, projectId: string, allRepos: readonly string[] = []): CreateWorkspaceParams {
  const all = allRepos.length > 0 && allRepos.length === form.repos.length && allRepos.every((name) => form.repos.includes(name));
  const base = form.base.trim();
  const setup = form.setup.trim();
  const shared = form.sharedDirectories.map((dir) => dir.trim()).filter((dir) => dir !== "");
  return {
    projectId,
    name: form.name,
    ...(form.repos.length > 0 && !all ? { repos: form.repos } : {}),
    ...(base !== "" ? { base } : {}),
    ...(form.includeFolders ? {} : { includeFolders: false }),
    ...(shared.length > 0 ? { sharedDirectories: shared } : {}),
    ...(setup !== "" ? { setup } : {}),
  };
}

/** The form can be sent: a valid name, and at least one repo when the project has repos to pick. */
export function canSubmitCreate(form: CreateWorkspaceForm, taken: readonly string[], rootLength = 0): boolean {
  return validateWorkspaceName(form.name, taken, rootLength) === null;
}
