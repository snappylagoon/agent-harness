import { describe, expect, test } from "bun:test";

import { FolderEventKind, decodeFolders, foldersTransition } from "../../apps/agent-harness-app/src/features/sidebar/SessionFolders";
import type { FolderEvent } from "../../apps/agent-harness-app/src/features/sidebar/SessionFolders";

const folder = (id: string, sessionIds: string[]) => ({ id, name: id, collapsed: false, sessionIds });
const start = [folder("f", ["a", "b"]), folder("g", ["c"])];
const members = (event: FolderEvent) => foldersTransition(start, event).map((one) => one.sessionIds.join(""));

describe("session folders", () => {
  test.each<[string, FolderEvent, string[]]>([
    ["grouping two sessions makes a folder", { kind: FolderEventKind.Grouped, folderId: "h", targetId: "d", sourceId: "e" }, ["ab", "c", "de"]],
    ["adding moves a session and drops an emptied folder", { kind: FolderEventKind.Added, folderId: "f", sessionId: "c" }, ["abc"]],
    ["removing takes a session out", { kind: FolderEventKind.Removed, sessionId: "a" }, ["b", "c"]],
    ["deleting a folder keeps the others", { kind: FolderEventKind.Deleted, folderId: "f" }, ["c"]],
    ["a gone folder changes nothing", { kind: FolderEventKind.Added, folderId: "gone", sessionId: "a" }, ["ab", "c"]],
  ])("%s", (_, event, expected) => expect(members(event)).toEqual(expected));

  test("a damaged stored value reads as no folders", () => {
    expect(decodeFolders("{")).toEqual([]);
    expect(decodeFolders('[{"id":1}]')).toEqual([]);
  });
});
