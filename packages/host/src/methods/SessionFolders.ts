import { FolderOrigin, FolderScope, WorkspaceFolderErrorCode } from "@agent-harness/core";
import type { AiCaller } from "@agent-harness/core";
import { WorkspaceAccess, WorkspaceFolderRefused, validWorkspaceFolder } from "@agent-harness/agent";
import type { WorkspaceFolder } from "@agent-harness/agent";
import { newSessionFolder } from "@agent-harness/sessions";
import type { SessionFolder } from "@agent-harness/sessions";
import { SessionAction, SessionForbidden, SessionNotFound, SessionRefused, loadSession } from "@agent-harness/sessions/services";
import type { SessionEnv } from "@agent-harness/sessions/services";

import { seedChatFolders } from "../ChatReach";
import type { IHost } from "../Host";
import { isOperator } from "./Config";
import { announceWorkspaceFolders, storeOf } from "./WorkspaceFolders";

/**
 * The host's methods for the folders of one chat (docs/specs/2026-12-18-chat-folder-scopes-plan.md): a list per chat, a project-folders flag,
 * and the library (`workspace.folders.*`, the host's folder file) every chat starts from.
 *
 * Every entry first copies the library into the chat once (the lazy seed; `seedOnce` is idempotent, so two first calls make one copy).
 * `scope` `chat` touches the chat's list only. `scope` `global` on add also writes the library (and creates no project); on remove and
 * set_access it acts on the library only, so the chats keep their copies. `full` access is an operator's in both scopes.
 */

export type SessionFolderRow = { readonly path: string; readonly access: WorkspaceAccess; readonly origin: FolderOrigin };
export type SessionFolderList = { readonly items: readonly SessionFolderRow[]; readonly project_folders_enabled: boolean };
type Who = { readonly caller: AiCaller; readonly sessionId: string };
type Scoped = { readonly scope: FolderScope };

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** The library; empty when the host keeps no folder file (a chat's own list still works). */
function libraryOf(host: IHost): readonly WorkspaceFolder[] {
  return host.workspaceFoldersFile === null ? [] : storeOf(host).list();
}

function valid(path: string): string {
  try {
    return validWorkspaceFolder(path);
  } catch (error) {
    if (error instanceof WorkspaceFolderRefused) {
      throw new SessionRefused(WorkspaceFolderErrorCode.Invalid, error.message);
    }
    throw error;
  }
}

/** Widening to `full` (a new row with it, or `ask` to `full`) is an operator's. */
function guardFull(host: IHost, caller: AiCaller, access: WorkspaceAccess, current: WorkspaceAccess | undefined): void {
  if (access === WorkspaceAccess.Full && current !== WorkspaceAccess.Full && !isOperator(host, caller)) {
    throw new SessionForbidden(WorkspaceFolderErrorCode.Forbidden, "only an operator may let the file tools write in a folder without asking: use ask access");
  }
}

/** Load the session (`session_not_found`, `session_forbidden`) and copy the library into its list once. */
async function seeded(host: IHost, env: SessionEnv, who: Who, action: SessionAction): Promise<void> {
  await loadSession(env, who.sessionId, who.caller, { action });
  await seedChatFolders(env.uow, who.sessionId, libraryOf(host));
}

async function rowOf(host: IHost, env: SessionEnv, sessionId: string, path: string): Promise<SessionFolderRow> {
  const found = (await env.uow.sessionFolders.list(sessionId)).find((row) => same(row.path, path));
  if (found === undefined) {
    throw new SessionNotFound(WorkspaceFolderErrorCode.NotFound, `'${path}' is not one of this chat's folders`);
  }
  return view(found, libraryOf(host));
}

function view(row: SessionFolder, library: readonly WorkspaceFolder[]): SessionFolderRow {
  return { path: row.path, access: row.access as WorkspaceAccess, origin: library.some((one) => same(one.path, row.path)) ? FolderOrigin.Global : FolderOrigin.Chat };
}

export async function listSessionFolders(host: IHost, who: Who): Promise<SessionFolderList> {
  return await host.withEnv(async (env) => {
    await seeded(host, env, who, SessionAction.View);
    const library = libraryOf(host);
    const prefs = await env.uow.sessionFolders.prefs(who.sessionId);
    return { items: (await env.uow.sessionFolders.list(who.sessionId)).map((row) => view(row, library)), project_folders_enabled: prefs?.projectFoldersEnabled ?? false };
  });
}

export async function addSessionFolder(host: IHost, input: Who & Scoped & { readonly path: string; readonly access: WorkspaceAccess }): Promise<SessionFolderRow> {
  const real = valid(input.path);
  const row = await host.withEnv(async (env) => {
    await seeded(host, env, input, SessionAction.Admin);
    const current = (await env.uow.sessionFolders.list(input.sessionId)).find((one) => same(one.path, real));
    guardFull(host, input.caller, input.access, current?.access as WorkspaceAccess | undefined);
    if (input.scope === FolderScope.Global) {
      const store = storeOf(host);
      guardFull(host, input.caller, input.access, store.list().find((one) => same(one.path, real))?.access);
      store.add(real, input.access);
    }
    const position = current?.position ?? (await env.uow.sessionFolders.list(input.sessionId)).length;
    await env.uow.sessionFolders.add(newSessionFolder({ sessionId: input.sessionId, path: real, access: input.access, position }));
    return await rowOf(host, env, input.sessionId, real);
  });
  if (input.scope === FolderScope.Global) await announceWorkspaceFolders(host);
  await host.sessionReach(input.sessionId);
  return row;
}

export async function removeSessionFolder(host: IHost, input: Who & Scoped & { readonly path: string }): Promise<Record<string, never>> {
  await host.withEnv(async (env) => {
    await seeded(host, env, input, SessionAction.Admin);
    if (input.scope === FolderScope.Global) {
      if (!storeOf(host).remove(input.path)) {
        throw new SessionNotFound(WorkspaceFolderErrorCode.NotFound, `'${input.path}' is not in the library of folders`);
      }
    } else if ((await env.uow.sessionFolders.remove(input.sessionId, input.path)) === 0) {
      throw new SessionNotFound(WorkspaceFolderErrorCode.NotFound, `'${input.path}' is not one of this chat's folders`);
    }
  });
  if (input.scope === FolderScope.Global) await announceWorkspaceFolders(host);
  await host.sessionReach(input.sessionId);
  return {};
}

export async function setSessionFolderAccess(host: IHost, input: Who & Scoped & { readonly path: string; readonly access: WorkspaceAccess }): Promise<SessionFolderRow> {
  const row = await host.withEnv(async (env) => {
    await seeded(host, env, input, SessionAction.Admin);
    if (input.scope === FolderScope.Global) {
      const store = storeOf(host);
      const current = store.list().find((one) => same(one.path, input.path));
      if (current === undefined) {
        throw new SessionNotFound(WorkspaceFolderErrorCode.NotFound, `'${input.path}' is not in the library of folders`);
      }
      guardFull(host, input.caller, input.access, current.access);
      store.add(current.path, input.access);
      return { path: current.path, access: input.access, origin: FolderOrigin.Global };
    }
    const current = (await env.uow.sessionFolders.list(input.sessionId)).find((one) => same(one.path, input.path));
    if (current === undefined) {
      throw new SessionNotFound(WorkspaceFolderErrorCode.NotFound, `'${input.path}' is not one of this chat's folders`);
    }
    guardFull(host, input.caller, input.access, current.access as WorkspaceAccess);
    await env.uow.sessionFolders.setAccess(input.sessionId, current.path, input.access);
    return await rowOf(host, env, input.sessionId, current.path);
  });
  if (input.scope === FolderScope.Global) await announceWorkspaceFolders(host);
  await host.sessionReach(input.sessionId);
  return row;
}

export async function setSessionProjectFolders(host: IHost, input: Who & { readonly enabled: boolean }): Promise<{ readonly project_folders_enabled: boolean }> {
  const result = await host.withEnv(async (env) => {
    await seeded(host, env, input, SessionAction.Admin);
    await env.uow.sessionFolders.setProjectFolders(input.sessionId, input.enabled);
    return { project_folders_enabled: input.enabled };
  });
  await host.sessionReach(input.sessionId);
  return result;
}
