import { WorkspaceFolderErrorCode } from "@agent-harness/core";
import { EventType } from "@agent-harness/event-bus";
import type { AiCaller } from "@agent-harness/core";
import { WorkspaceAccess, WorkspaceFolderRefused, workspaceFolderStore } from "@agent-harness/agent";
import type { WorkspaceFolder } from "@agent-harness/agent";
import { SessionForbidden, SessionNotFound, SessionRefused } from "@agent-harness/sessions/services";

import type { IHost } from "../Host";
import { publishHostEvent } from "./Changes";
import { isOperator } from "./Config";
import { hostEnsureFolderProject, hostFolderProjects } from "./Projects";
import type { FolderProject } from "./Projects";

/**
 * The host's methods for the folders given to the file tools besides each session's own (docs/PLUGINS.md, "Folders you add"): a list kept in one file
 * (`workspaceFolders` option), the same for every session. The tools read the same list on every call, so a change applies to the next one.
 *
 * Who may: anyone who may write sessions adds, changes and removes a folder, and what the model may do there is `ask` (a write asks first, as in its own folder).
 * `full` access (a write there runs without asking) is the widening only an operator may do, as running a session without asking is (`workspace_folder_forbidden`).
 *
 * Adding a folder also makes its project (docs/PROJECTS.md): `coding` when it holds git, `folder` otherwise, nothing new when it is already in one.
 * The project step never fails the add. Removing a folder leaves its project.
 */

/** A folder given to the file tools, with the project it is in when there is one. */
export type WorkspaceFolderWithProject = WorkspaceFolder & { readonly project?: FolderProject };

export type AddWorkspaceFolderInput = { readonly caller: AiCaller; readonly path: string; readonly access: WorkspaceAccess };

export function storeOf(host: IHost) {
  const file = host.workspaceFoldersFile;
  if (file === null) {
    throw new SessionRefused(WorkspaceFolderErrorCode.NotConfigured, "this host keeps no list of folders for the file tools: start it with a data folder");
  }
  return workspaceFolderStore(file);
}

/** The folders with the project each is in (a lookup by the repos' dedupe keys); a folder in none has no `project`. */
export async function listWorkspaceFoldersWithProjects(host: IHost, caller: AiCaller): Promise<{ readonly items: readonly WorkspaceFolderWithProject[] }> {
  const { items } = listWorkspaceFolders(host);
  const projects = await hostFolderProjects(host, { caller, paths: items.map((folder) => folder.path) });
  return { items: items.map((folder, index) => (projects[index] === null ? folder : { ...folder, project: projects[index] as FolderProject })) };
}

/** Tell the readers the library changed (best effort, after the file was written). */
export function announceWorkspaceFolders(host: IHost): Promise<void> {
  return publishHostEvent(host, EventType.WorkspaceFoldersChanged, null, {});
}

export function listWorkspaceFolders(host: IHost): { readonly items: readonly WorkspaceFolder[] } {
  return { items: storeOf(host).list() };
}

export async function addWorkspaceFolder(host: IHost, input: AddWorkspaceFolderInput): Promise<WorkspaceFolderWithProject> {
  const store = storeOf(host);
  const existing = store.list().find((folder) => folder.path.toLowerCase() === input.path.toLowerCase());
  // making a folder more permissive than it is (a new one with `full`, or `ask` to `full`) is the operator's
  if (input.access === WorkspaceAccess.Full && existing?.access !== WorkspaceAccess.Full && !isOperator(host, input.caller)) {
    throw new SessionForbidden(WorkspaceFolderErrorCode.Forbidden, "only an operator may let the file tools write in a folder without asking: add it with ask access");
  }
  let folder: WorkspaceFolder;
  try {
    folder = store.add(input.path, input.access);
  } catch (error) {
    if (error instanceof WorkspaceFolderRefused) {
      throw new SessionRefused(WorkspaceFolderErrorCode.Invalid, error.message);
    }
    throw error;
  }
  const project = await hostEnsureFolderProject(host, { caller: input.caller, path: folder.path });
  // the project links the folder as a repo with `ask` access: the access the caller gave is put back
  folder = store.add(folder.path, folder.access);
  await announceWorkspaceFolders(host);
  return project === null ? folder : { ...folder, project };
}

export function removeWorkspaceFolder(host: IHost, input: { readonly caller: AiCaller; readonly path: string }): Record<string, never> {
  // taking a folder away narrows what the model may reach, so anyone who may write sessions may, whatever its access
  if (!storeOf(host).remove(input.path)) {
    throw new SessionNotFound(WorkspaceFolderErrorCode.NotFound, `'${input.path}' is not one of the folders given to the file tools`);
  }
  void announceWorkspaceFolders(host);
  return {};
}
