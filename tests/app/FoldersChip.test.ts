import { describe, expect, test } from "bun:test";

// The modal test that shares this process loads React DOM: happy-dom goes first (Dom.ts).
import "./DomRegister";

import { modalText, type ModalTexts } from "@agent-harness/app/features/chat/ModalText";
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

describe("the title and line of a composer modal", () => {
  const scoped: ModalTexts = {
    title: "Folders for this chat",
    about: "chat line",
    adding: { title: "Add a folder for this chat", about: "chat add line" },
    project: { title: "Folders for this project", about: "project line", adding: { title: "Add a folder for this project", about: "project add line" } },
  };
  test.each<[string, string | null, boolean, string]>([
    ["a chat, the list", null, false, "Folders for this chat"],
    ["a chat, the add form", null, true, "Add a folder for this chat"],
    ["a project, the list", "p1", false, "Folders for this project"],
    ["a project, the add form", "p1", true, "Add a folder for this project"],
  ])("%s", (_name, projectId, adding, title) => {
    expect(modalText(scoped, projectId, adding).title).toBe(title);
  });

  test("a modal with no project texts reads the same in a project", () => {
    expect(modalText({ title: "Skills", about: "line" }, "p1", true)).toEqual({ title: "Skills", about: "line" });
  });
});
