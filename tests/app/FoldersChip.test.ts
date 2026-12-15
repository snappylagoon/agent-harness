import { describe, expect, test } from "bun:test";

import { chipFolders } from "@agent-harness/app/features/chat/FoldersChip";

describe("the folders the composer names", () => {
  const workspace = ["/everything/a", "/everything/b"];
  test.each<[string, string | null, readonly string[], readonly string[]]>([
    ["in a project: only the project's folders", "p1", ["/project/x"], ["/project/x"]],
    ["in a project with none: none, not the workspace's", "p1", [], []],
    ["outside a project: the folders given to every session", null, [], workspace],
  ])("%s", (_name, projectId, repos, expected) => {
    expect(chipFolders(projectId, workspace, repos)).toEqual(expected);
  });
});
