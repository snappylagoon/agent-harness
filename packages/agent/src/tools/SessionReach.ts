import { resolve } from "node:path";
import { WorkspaceAccess } from "./Workspaces";
import type { WorkspaceFolder } from "./Workspaces";

/** What a session can reach. Pure: the host fills it from the session's rows, the project and the toggle. */
export type SessionReachInput = {
  /** A project-bound session reaches its project folders only (repos and reference folders), never the chat list. */
  readonly projectBound: boolean;
  readonly projectFolders: readonly WorkspaceFolder[];
  /** The chat's own list (library entries copied in, added folders). */
  readonly chatList: readonly WorkspaceFolder[];
  /** The chat's project folders toggle. */
  readonly projectFoldersEnabled: boolean;
  /** The repos of the project the chat names; with the toggle on they join the reach as ask. */
  readonly chatProjectRepos: readonly WorkspaceFolder[];
};

/** The folders a session reaches. No session gives an empty list: the library is never a fallback. */
export function sessionReach(input: SessionReachInput | undefined): readonly WorkspaceFolder[] {
  if (input === undefined) {
    return [];
  }
  if (input.projectBound) {
    return input.projectFolders;
  }
  if (!input.projectFoldersEnabled) {
    return input.chatList;
  }
  const taken = new Set(input.chatList.map((folder) => resolve(folder.path)));
  const repos: WorkspaceFolder[] = [];
  for (const repo of input.chatProjectRepos) {
    const key = resolve(repo.path);
    if (!taken.has(key)) {
      taken.add(key);
      repos.push({ path: repo.path, access: WorkspaceAccess.Ask });
    }
  }
  return [...input.chatList, ...repos];
}
