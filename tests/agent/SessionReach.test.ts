import { expect, test } from "bun:test";
import { WorkspaceAccess, sessionReach } from "@agent-harness/agent";
import type { SessionReachInput, WorkspaceFolder } from "@agent-harness/agent";

const full = (path: string): WorkspaceFolder => ({ path, access: WorkspaceAccess.Full });
const ask = (path: string): WorkspaceFolder => ({ path, access: WorkspaceAccess.Ask });
const base: SessionReachInput = { projectBound: false, projectFolders: [], chatList: [], projectFoldersEnabled: false, chatProjectRepos: [] };

test.each<[string, SessionReachInput | undefined, readonly WorkspaceFolder[]]>([
  ["no session reaches nothing", undefined, []],
  ["chat: its list only", { ...base, chatList: [full("/a")] }, [full("/a")]],
  ["chat: toggle off adds no repos", { ...base, chatList: [ask("/a")], chatProjectRepos: [full("/r")] }, [ask("/a")]],
  ["chat: toggle on adds repos as ask", { ...base, chatList: [full("/a")], projectFoldersEnabled: true, chatProjectRepos: [full("/r")] }, [full("/a"), ask("/r")]],
  ["chat: a duplicate path keeps the list entry", { ...base, chatList: [full("/r")], projectFoldersEnabled: true, chatProjectRepos: [ask("/r")] }, [full("/r")]],
  ["project session: project folders, not the chat list or toggle", { ...base, projectBound: true, projectFolders: [ask("/p")], chatList: [full("/a")], projectFoldersEnabled: true, chatProjectRepos: [full("/r")] }, [ask("/p")]],
])("%s", (_name, input, expected) => {
  expect(sessionReach(input)).toEqual(expected);
});
