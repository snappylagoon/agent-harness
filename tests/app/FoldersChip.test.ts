import { describe, expect, test } from "bun:test";

// The modal test that shares this process loads React DOM: happy-dom goes first (Dom.ts).
import "./DomRegister";

import { modalText, type ModalTexts } from "@agent-harness/app/features/chat/ModalText";
import { chipFolders } from "@agent-harness/app/features/chat/FoldersChip";
import { ORIGIN_LABEL } from "@agent-harness/app/features/settings/Folders";
import { FolderOrigin } from "@agent-harness/core/SessionFolders";
import { folderTip, sessionChipFolders, givenChipFolders, repoChipFolders, type ChipFolder } from "@agent-harness/app/features/settings/FolderLists";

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

describe("a chat's own list", () => {
  test("the chip names the rows of the list with their access", () => {
    const list = { items: [{ path: "/a", access: "ask" as const, origin: FolderOrigin.Global }, { path: "/b", access: "full" as const, origin: FolderOrigin.Chat }], projectFoldersEnabled: false };
    expect(sessionChipFolders(list)).toEqual([{ path: "/a", access: "ask" }, { path: "/b", access: "full" }]);
  });
  test.each([
    [FolderOrigin.Global, "Global"],
    [FolderOrigin.Chat, "This chat"],
  ])("the %s badge reads %s", (origin, label) => {
    expect(ORIGIN_LABEL[origin]).toBe(label);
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

describe("the chip's view of the folders and its tooltip", () => {
  const given = [{ path: "/a", access: "ask" as const }, { path: "/b", access: "full" as const }];
  const repos = [{ path: "/r" }, { path: "/s" }];
  test.each<[string, string | null, readonly ChipFolder[], string]>([
    ["workspace folders say their access", null, givenChipFolders(given), "The model can also reach: /a (ask before writing); /b (full access)"],
    ["a project's folders have no access", "p1", repoChipFolders(repos), "This project's folders: /r; /s"],
  ])("%s", (_name, projectId, folders, tip) => {
    expect(folderTip(projectId, folders)).toBe(tip);
  });

  test("a project's folder has no access, whatever else the host sends", () => {
    expect(repoChipFolders([{ path: "/r", access: "full" } as { path: string }])).toEqual([{ path: "/r", access: null }]);
  });
});
