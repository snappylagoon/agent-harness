import { EventType } from "@agent-harness/event-bus";
import { FolderOrigin, FolderScope } from "@agent-harness/core/SessionFolders";
import { fail } from "@agent-harness/client-sdk/testing";
import type { Script } from "@agent-harness/client-sdk/testing";

import type { DemoContext } from "./Context";
import type { DemoProjects } from "./Projects";

// The folders given to the file tools in the demo world (docs/PLUGINS.md, "Folders you add"): a list in memory, with the host's refusals (a path that is not
// absolute, a whole drive, a folder of keys, `full` access for a caller who is not an operator) and nothing behind it: no folder is looked at. Adding a folder also
// makes its project (`coding` for a name the demo takes for git, else `folder`), as the host does.

type Access = "ask" | "full";
type Folder = { path: string; access: Access };

const ABSOLUTE = /^([A-Za-z]:[\\/]|\/|\\\\)/;
const DRIVE_ROOT = /^([A-Za-z]:[\\/]?|\/)$/;
const SECRET = /(^|[\\/])\.(ssh|aws|gnupg|kube|docker|git)([\\/]|$)/i;

const withProject = (project: { id: string; kind: "coding" | "folder" } | undefined) => (project === undefined ? {} : { project });

/** A chat's list: copied from the library on the first read or write (the host's seed), then its own; `projectFolders` is the toggle. */
type ChatList = { folders: Folder[]; projectFolders: boolean };

/** The refusals of an added folder, as the host's `workspace.folders.add` gives them. */
function assertFolderPath(path: string): void {
  if (!ABSOLUTE.test(path)) {
    throw fail("workspace_folder_invalid", `'${path}' is not an absolute path`);
  }
  if (DRIVE_ROOT.test(path)) {
    throw fail("workspace_folder_invalid", `'${path}' is a whole drive: give a folder in it`);
  }
  if (SECRET.test(path)) {
    throw fail("workspace_folder_invalid", `'${path}' holds keys or credentials by its name and is never given to the tools`);
  }
}

export function createFolders(context: DemoContext, projects: DemoProjects): Script {
  const folders: Folder[] = [{ path: String.raw`C:\Demo\Projects\agent-harness`, access: "ask" }];
  const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();
  const full = (wanted: Access, held: Access | undefined): void => {
    if (wanted === "full" && held !== "full" && !context.operator) {
      throw fail("workspace_folder_forbidden", "only an operator may let the file tools write in a folder without asking: add it with ask access");
    }
  };
  const lists = new Map<string, ChatList>();
  const listOf = (sessionId: string): ChatList => {
    context.sessionOf(sessionId);
    let list = lists.get(sessionId);
    if (list === undefined) {
      list = { folders: folders.map((folder) => ({ ...folder })), projectFolders: false };
      lists.set(sessionId, list);
    }
    return list;
  };
  const originOf = (path: string): FolderOrigin => (folders.some((folder) => same(folder.path, path)) ? FolderOrigin.Global : FolderOrigin.Chat);
  const viewOf = (folder: Folder) => ({ ...folder, origin: originOf(folder.path) });
  const told = (sessionId: string): void => context.publish?.(EventType.SessionFoldersChanged, sessionId, { session_id: sessionId });
  const libraryTold = (): void => context.publish?.(EventType.WorkspaceFoldersChanged, null, {});
  return {
    "workspace.folders.list": () => ({ items: folders.map((folder) => ({ ...folder, ...withProject(projects.projectOf(folder.path)) })), nextCursor: null }),
    "workspace.folders.add": (params) => {
      const { path, access } = params as { path: string; access?: Access };
      const wanted: Access = access ?? "ask";
      assertFolderPath(path);
      const existing = folders.find((folder) => same(folder.path, path));
      if (wanted === "full" && existing?.access !== "full" && !context.operator) {
        throw fail("workspace_folder_forbidden", "only an operator may let the file tools write in a folder without asking: add it with ask access");
      }
      if (existing === undefined) {
        folders.push({ path, access: wanted });
      } else {
        existing.access = wanted;
      }
      return { path, access: wanted, ...withProject(projects.ensure(path)) };
    },
    "workspace.folders.remove": (params) => {
      const { path } = params as { path: string };
      const at = folders.findIndex((folder) => same(folder.path, path));
      if (at < 0) {
        throw fail("workspace_folder_not_found", `'${path}' is not one of the folders given to the file tools`);
      }
      folders.splice(at, 1);
      return {};
    },
    "session.folders.list": (params) => {
      const list = listOf((params as { sessionId: string }).sessionId);
      return { items: list.folders.map(viewOf), projectFoldersEnabled: list.projectFolders };
    },
    "session.folders.add": (params) => {
      const { sessionId, path, access, scope } = params as { sessionId: string; path: string; access?: Access; scope?: FolderScope };
      const wanted: Access = access ?? "ask";
      const list = listOf(sessionId);
      assertFolderPath(path);
      const inChat = list.folders.find((folder) => same(folder.path, path));
      const inLibrary = folders.find((folder) => same(folder.path, path));
      full(wanted, scope === FolderScope.Global ? inLibrary?.access : inChat?.access);
      if (scope === FolderScope.Global) {
        if (inLibrary === undefined) {
          folders.push({ path, access: wanted });
        } else {
          inLibrary.access = wanted;
        }
        libraryTold();
      }
      if (inChat === undefined) {
        list.folders.push({ path, access: wanted });
      } else {
        inChat.access = wanted;
      }
      told(sessionId);
      return { path, access: wanted, origin: originOf(path) };
    },
    "session.folders.remove": (params) => {
      const { sessionId, path, scope } = params as { sessionId: string; path: string; scope?: FolderScope };
      const list = listOf(sessionId);
      // the library only (the chats keep their copies), or this chat only
      const from = scope === FolderScope.Global ? folders : list.folders;
      const at = from.findIndex((folder) => same(folder.path, path));
      if (at < 0) {
        throw fail("workspace_folder_not_found", `'${path}' is not one of the folders given to the file tools`);
      }
      from.splice(at, 1);
      if (scope === FolderScope.Global) {
        libraryTold();
      }
      told(sessionId);
      return {};
    },
    "session.folders.set_access": (params) => {
      const { sessionId, path, access, scope } = params as { sessionId: string; path: string; access: Access; scope?: FolderScope };
      const list = listOf(sessionId);
      const row = (scope === FolderScope.Global ? folders : list.folders).find((folder) => same(folder.path, path));
      if (row === undefined) {
        throw fail("workspace_folder_not_found", `'${path}' is not one of the folders given to the file tools`);
      }
      full(access, row.access);
      row.access = access;
      if (scope === FolderScope.Global) {
        libraryTold();
      }
      told(sessionId);
      return viewOf(row);
    },
    "session.folders.set_project_folders": (params) => {
      const { sessionId, enabled } = params as { sessionId: string; enabled: boolean };
      listOf(sessionId).projectFolders = enabled;
      told(sessionId);
      return { projectFoldersEnabled: enabled };
    },
  };
}
