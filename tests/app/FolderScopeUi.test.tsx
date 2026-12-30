import { afterEach, beforeAll, beforeEach, describe, expect, setDefaultTimeout, spyOn, test } from "bun:test";

import { choosePopupOption, cleanup, fireEvent, releaseDom, waitFor, within } from "./Dom";

import { FolderScope } from "@agent-harness/core/SessionFolders";
import * as Query from "@agent-harness/app/client/Query";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";

import { chat } from "./ComposerUi";


releaseDom();
setDefaultTimeout(30_000);
beforeAll(async () => {
  await Promise.all([
    ...["chat/ChatScreen", "sessions/NewSessionScreen", "settings/SettingsScreen"].map((screen) => import(`@agent-harness/app/screens/${screen}`)),
    import("@agent-harness/app/features/chat/PlusLists"),
    import("@agent-harness/app/features/layout/DockviewView"),
    import("@agent-harness/app/features/settings/FoldersTab"),
  ]);
}, 60_000);
beforeEach(() => {
  window.location.hash = "";
});
afterEach(() => cleanup());

const LIBRARY = String.raw`C:\Demo\Projects\library`;
const NOTES = String.raw`C:\Demo\Notes`;
const SHARED = String.raw`C:\Demo\Shared`;
const body = () => within(document.body);

type Ui = Awaited<ReturnType<typeof chat>>;

async function openDialog(ui: Ui): Promise<HTMLElement> {
  fireEvent.click(await waitFor(() => ui.view.container.querySelector<HTMLElement>("[data-slot=folders-chip]")!));
  const dialog = await waitFor(() => body().getByRole("dialog", { name: "Folders for this chat" }));
  await waitFor(() => within(dialog).getByRole("button", { name: `Remove ${LIBRARY} from this chat` }));
  return dialog;
}

async function addFolder(dialog: HTMLElement, path: string, scope?: FolderScope): Promise<void> {
  fireEvent.click(within(dialog).getByRole("button", { name: "Add folder" }));
  const form = await waitFor(() => body().getByRole("dialog", { name: "Add a folder for this chat" }));
  fireEvent.change(within(form).getByLabelText("Folder"), { target: { value: path } });
  if (scope !== undefined) {
    await choosePopupOption(within(form).getByRole("combobox", { name: "Where to add it" }), scope === FolderScope.Chat ? "This chat only" : "Global (every new chat, and this chat)");
  }
  fireEvent.click(within(form).getByRole("button", { name: "Add folder" }));
}

const chatPaths = async (ui: Ui) => (await ui.client.session.folders.list({ sessionId: ui.sessionId })).items.map((row) => row.path);
const libraryPaths = async (ui: Ui) => (await ui.client.workspace.folders.list({})).items.map((row) => row.path);
const rowOf = (dialog: HTMLElement, path: string): HTMLElement => dialog.querySelector<HTMLElement>(`[data-folder="${path.replaceAll("\\", "\\\\")}"]`)!;

describe("the scope of an added folder", () => {
  test("the scope control starts on This chat only", async () => {
    const ui = await chat(false);
    const dialog = await openDialog(ui);
    fireEvent.click(within(dialog).getByRole("button", { name: "Add folder" }));
    const form = await waitFor(() => body().getByRole("dialog", { name: "Add a folder for this chat" }));
    const scope = within(form).getByRole("combobox", { name: "Where to add it" });
    expect(scope.querySelector("[data-slot=select-value]")?.textContent).toBe("This chat only");
    fireEvent.click(scope);
    const popup = await body().findByRole("listbox");
    expect(within(popup).getAllByRole("option").map((option) => option.textContent)).toEqual(["This chat only", "Global (every new chat, and this chat)"]);
  });

  test.each([
    [FolderScope.Chat, false],
    [FolderScope.Global, true],
  ])("scope %s: the chat's list gets the path; the library gets it: %s", async (scope, inLibrary) => {
    const ui = await chat(false);
    const dialog = await openDialog(ui);
    const add = spyOn(ui.client.session.folders, "add");
    await addFolder(dialog, NOTES, scope);
    await waitFor(async () => expect(await chatPaths(ui)).toContain(NOTES));
    expect(add.mock.calls[0]![0]).toMatchObject({ sessionId: ui.sessionId, path: NOTES, scope });
    expect((await libraryPaths(ui)).includes(NOTES)).toBe(inLibrary);
  });
});

describe("the origin badge and the removals", () => {
  test("a Global row says Global, a chat-only row says This chat", async () => {
    const ui = await chat(false);
    const dialog = await openDialog(ui);
    await addFolder(dialog, NOTES);
    await waitFor(() => expect(rowOf(dialog, NOTES)).toBeTruthy());
    expect(rowOf(dialog, LIBRARY).querySelector("[data-origin]")!.textContent).toBe("Global");
    expect(rowOf(dialog, NOTES).querySelector("[data-origin]")!.textContent).toBe("This chat");
    expect(within(rowOf(dialog, NOTES)).queryByRole("button", { name: /from Global$/ })).toBeNull();
  });

  test.each([
    ["Remove from this chat", FolderScope.Chat, false],
    ["Remove from Global", FolderScope.Global, true],
  ])("%s: scope %s, the chat keeps the folder: %s", async (label, scope, chatKeeps) => {
    const ui = await chat(false);
    const dialog = await openDialog(ui);
    const remove = spyOn(ui.client.session.folders, "remove");
    fireEvent.click(within(rowOf(dialog, LIBRARY)).getByRole("button", { name: label === "Remove from Global" ? `Remove ${LIBRARY} from Global` : `Remove ${LIBRARY} from this chat` }));
    await waitFor(() => expect(remove.mock.calls[0]![0]).toMatchObject({ sessionId: ui.sessionId, path: LIBRARY, scope }));
    await waitFor(async () => expect((await chatPaths(ui)).includes(LIBRARY)).toBe(chatKeeps));
    expect((await libraryPaths(ui)).includes(LIBRARY)).toBe(scope === FolderScope.Chat);
  });

  test("the access select of a Global row sets this chat's list; the second one sets Global", async () => {
    const ui = await chat(false);
    const dialog = await openDialog(ui);
    const setAccess = spyOn(ui.client.session.folders, "setAccess");
    await choosePopupOption(within(rowOf(dialog, LIBRARY)).getByRole("combobox", { name: `Access of ${LIBRARY} in Global` }), "Ask before writing");
    await waitFor(() => expect(setAccess.mock.calls[0]![0]).toMatchObject({ path: LIBRARY, scope: FolderScope.Global }));
    await addFolder(dialog, SHARED);
    await waitFor(() => expect(rowOf(dialog, SHARED)).toBeTruthy());
    expect(within(rowOf(dialog, SHARED)).queryByLabelText(`Access of ${SHARED} in Global`)).toBeNull();
  });
});

describe("the Project folders switch", () => {
  test("a chat with no project: off and disabled, with the hint", async () => {
    const ui = await chat(false);
    const dialog = await openDialog(ui);
    const toggle = await waitFor(() => within(dialog).getByRole("switch", { name: "Project folders" }));
    expect(toggle.hasAttribute("data-disabled") || toggle.getAttribute("aria-disabled") === "true").toBe(true);
    expect(dialog.querySelector("[data-slot=project-folders-toggle]")!.getAttribute("title")).toBe("This chat has no project");
  });

  test("a chat with a project: the switch calls set_project_folders", async () => {
    const demo = createDemoBackend({ validate: true });
    const { client } = demo;
    const bound = spyOn(client.sessions.project, "get");
    const set = spyOn(client.session.folders, "setProjectFolders");
    const queries = Query.createQueryClient();
    const createQueries = spyOn(Query, "createQueryClient").mockReturnValue(queries);
    let ui: Ui | undefined;
    try {
      ui = await chat(false, [], { connection: { client, mode: "demo", label: "Fixture", dispose: () => client.close() } });
      const { sessionId } = ui;
      expect(createQueries).toHaveBeenCalled();
      bound.mockResolvedValue({ project: { id: "p1" }, workspace: null, writer: null } as never);
      // App resolves the unbound chat route before the fixture changes its binding.
      // Reset only the binding query, cancelling any initial request and fetching
      // the mock before the composer opens the real folders dialog.
      await queries.resetQueries({ queryKey: Query.keys.sessions.project(sessionId), exact: true });
      const dialog = await openDialog(ui);
      const toggle = await waitFor(() => {
        const found = within(dialog).getByRole("switch", { name: "Project folders" });
        expect(found.hasAttribute("data-disabled")).toBe(false);
        return found;
      });
      fireEvent.click(toggle);
      await waitFor(() => expect(set.mock.calls).toEqual([[{ sessionId, enabled: true }]]));
      expect(bound).toHaveBeenCalled();
      await waitFor(async () => expect((await client.session.folders.list({ sessionId })).projectFoldersEnabled).toBe(true));
    } finally {
      ui?.view.unmount();
      createQueries.mockRestore();
      queries.clear();
      bound.mockRestore();
      set.mockRestore();
      await client.close();
    }
  });
});
