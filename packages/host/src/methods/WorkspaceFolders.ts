import { WorkspaceFolderErrorCode } from "@agent-harness/core";
import { EventType } from "@agent-harness/event-bus";
import type { AiCaller } from "@agent-harness/core";
import { WorkspaceAccess, WorkspaceFolderRefused, samePlace, workspaceFolderStore } from "@agent-harness/agent";
import type { WorkspaceFolder } from "@agent-harness/agent";
import { SessionForbidden, SessionNotFound, SessionRefused } from "@agent-harness/sessions/services";

import type { IHost } from "../Host";
import { publishHostEvent } from "./Changes";
import { isOperator } from "./Config";

/**
 * The host's methods for the folders given to the file tools besides each session's own (docs/PLUGINS.md, "Folders you add"): a list kept in one file
 * (`workspaceFolders` option), the same for every session. The tools read the same list on every call, so a change applies to the next one.
 *
 * Who may: anyone who may write sessions adds, changes and removes a folder, and what the model may do there is `ask` (a write asks first, as in its own folder).
 * `full` access (a write there runs without asking) is the widening only an operator may do, as running a session without asking is (`workspace_folder_forbidden`).
 *
 * The list is the library: adding a folder makes no project, and a repo added to a project is not written here. A remove touches this list only.
 * One time, `cleanWorkspaceFolderLibrary` removes what the earlier version wrote for project repos (a folder a project repo holds, with `ask` access).
 */

export type AddWorkspaceFolderInput = { readonly caller: AiCaller; readonly path: string; readonly access: WorkspaceAccess };

export function storeOf(host: IHost) {
  const file = host.workspaceFoldersFile;
  if (file === null) {
    throw new SessionRefused(WorkspaceFolderErrorCode.NotConfigured, "this host keeps no list of folders for the file tools: start it with a data folder");
  }
  return workspaceFolderStore(file);
}

/** Tell the readers the library changed (best effort, after the file was written). */
export function announceWorkspaceFolders(host: IHost): Promise<void> {
  return publishHostEvent(host, EventType.WorkspaceFoldersChanged, null, {});
}

export function listWorkspaceFolders(host: IHost): { readonly items: readonly WorkspaceFolder[] } {
  return { items: storeOf(host).list() };
}

export function addWorkspaceFolder(host: IHost, input: AddWorkspaceFolderInput): WorkspaceFolder {
  const store = storeOf(host);
  const existing = store.list().find((folder) => folder.path.toLowerCase() === input.path.toLowerCase());
  // making a folder more permissive than it is (a new one with `full`, or `ask` to `full`) is the operator's
  if (input.access === WorkspaceAccess.Full && existing?.access !== WorkspaceAccess.Full && !isOperator(host, input.caller)) {
    throw new SessionForbidden(WorkspaceFolderErrorCode.Forbidden, "only an operator may let the file tools write in a folder without asking: add it with ask access");
  }
  try {
    const folder = store.add(input.path, input.access);
    void announceWorkspaceFolders(host);
    return folder;
  } catch (error) {
    if (error instanceof WorkspaceFolderRefused) {
      throw new SessionRefused(WorkspaceFolderErrorCode.Invalid, error.message);
    }
    throw error;
  }
}

export function removeWorkspaceFolder(host: IHost, input: { readonly caller: AiCaller; readonly path: string }): Record<string, never> {
  // taking a folder away narrows what the model may reach, so anyone who may write sessions may, whatever its access
  if (!storeOf(host).remove(input.path)) {
    throw new SessionNotFound(WorkspaceFolderErrorCode.NotFound, `'${input.path}' is not one of the folders given to the file tools`);
  }
  void announceWorkspaceFolders(host);
  return {};
}

/**
 * The one-time cleanup of the library (docs/PLUGINS.md, "Folders you add"): it removes a library path only when a project repo holds the same path and its access is
 * `ask`, lists what it removes in the log, and sets a marker in the file so it runs once. It never fails the host: on an error it skips and leaves the marker unset.
 * It reads the repo paths through the unit of work and runs no git.
 */
export async function cleanWorkspaceFolderLibrary(host: IHost): Promise<readonly string[]> {
  const file = host.workspaceFoldersFile;
  if (file === null) {
    return [];
  }
  try {
    const store = workspaceFolderStore(file);
    if (store.isCleaned) {
      return [];
    }
    const repoPaths = await host.withEnv(async (env) => {
      const paths: string[] = [];
      for (const project of await env.uow.projects.list(host.tenant)) {
        for (const repo of await env.uow.projects.listRepos(project.id)) {
          paths.push(repo.path);
        }
      }
      return paths;
    });
    const removed = store.cleanup((path) => repoPaths.some((repo) => samePlace(repo, path)));
    if (removed.length > 0) {
      console.warn(`workspace folder library cleanup: removed ${removed.length} project repo path(s) that the earlier version had added: ${removed.join(", ")}`);
    }
    return removed;
  } catch (error) {
    console.warn(`workspace folder library cleanup skipped: ${error instanceof Error ? error.message : String(error)}`);
    return [];
  }
}
