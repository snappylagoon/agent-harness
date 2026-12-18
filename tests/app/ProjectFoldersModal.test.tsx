import { afterEach, beforeAll, beforeEach, describe, expect, setDefaultTimeout, spyOn, test } from "bun:test";

// Dom.ts installs happy-dom: it must be evaluated before React DOM and Base UI load.
import { cleanup, fireEvent, releaseDom, render, waitFor, waitUntilGone, within } from "./Dom";

import { App } from "@agent-harness/app/App";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";

import { chat } from "./ComposerUi";

// The composer's Folders modal follows the scope: a chat lists its own list (session.folders.*), a project lists its own folders (docs/APP.md, "Composer modals").

releaseDom();
// a cold lazy chunk plus a session round trip can take over bun's 5 s default (as in Ui.test.tsx)
setDefaultTimeout(30_000);
// the screens and the dock are lazy chunks: loaded once up front, as Ui.test.tsx does
beforeAll(async () => {
  await Promise.all([
    ...["chat/ChatScreen", "sessions/NewSessionScreen", "settings/SettingsScreen"].map((screen) => import(`@agent-harness/app/screens/${screen}`)),
    import("@agent-harness/app/features/chat/PlusLists"),
    import("@agent-harness/app/features/layout/DockviewView"),
    import("@agent-harness/app/features/settings/FoldersTab"),
    import("@agent-harness/app/features/settings/ProjectFoldersTab"),
  ]);
}, 60_000);
beforeEach(() => {
  window.location.hash = "";

});
afterEach(() => cleanup());

const SHOP = String.raw`C:\Demo\Shop`;
const body = () => within(document.body);

/** A project with one folder, its new-session page open. */
async function projectPage() {
  const demo = createDemoBackend({ validate: true });
  const client = demo.client;
  const project = await client.projects.create({ name: "Shop", repos: [SHOP] });
  window.location.hash = `#/projects/${project.id}/new`;
  const view = render(<App connection={{ mode: "demo", client, label: "Demo data (in memory)", dispose: () => client.close() }} />);
  const box = await waitFor(() => view.getByLabelText("Message") as HTMLTextAreaElement, { timeout: 5000 });
  return { client, project, view, form: within(box.closest("form")!) };
}

describe("the Folders modal in a project", () => {
  test("lists only the project's folders, with no access select", async () => {
    const ui = await projectPage();
    fireEvent.click(await waitFor(() => ui.view.container.querySelector<HTMLElement>("[data-slot=folders-chip]")!));
    const dialog = await waitFor(() => body().getByRole("dialog", { name: "Folders for this project" }));
    await waitFor(() => within(dialog).getByRole("button", { name: `Remove ${SHOP}` }));
    expect(within(dialog).getAllByRole("button", { name: /^Remove / })).toHaveLength(1);
    expect(within(dialog).queryByLabelText(/^Access of /)).toBeNull();
  });

  test.each(["List view", "Grid view"])("%s: a click on a folder opens its detail, the Remove button does not; the header is locked", async (view) => {
    const ui = await projectPage();
    fireEvent.click(await waitFor(() => ui.view.container.querySelector<HTMLElement>("[data-slot=folders-chip]")!));
    const dialog = await waitFor(() => body().getByRole("dialog", { name: "Folders for this project" }));
    fireEvent.click(within(dialog).getByRole("button", { name: view }));
    const entry = await waitFor(() => dialog.querySelector<HTMLElement>("[data-folder]")!);
    expect(dialog.querySelector("[data-slot=scroll-pages]")!.className).toContain("[&_[data-slot=table-header]_th]:sticky");
    expect(dialog.querySelector("table") !== null).toBe(view === "List view");
    // the kind line (the branch cell of a table, the badge of a card) is a plain part of the row
    fireEvent.click(entry.querySelector("td:nth-child(2), span[data-slot=badge]")!);
    const detail = await waitFor(() => body().getByRole("dialog", { name: "Shop" }));
    for (const label of ["Name", "Kind", "Path", "Branch", "Remotes"]) {
      expect(within(detail).getByText(label)).toBeTruthy();
    }
    fireEvent.keyDown(detail, { key: "Escape" });
    await waitUntilGone(() => body().queryByRole("dialog", { name: "Shop" }));
    // the Remove button is its own: it opens no detail
    fireEvent.click(within(entry).getByRole("button", { name: `Remove ${SHOP}` }));
    expect(body().queryByRole("dialog", { name: "Shop" })).toBeNull();
  });

  test("Add folder adds the path to the project's folders", async () => {
    const ui = await projectPage();
    const projectAdd = spyOn(ui.client.projects.repos, "add");
    const chatAdd = spyOn(ui.client.workspace.folders, "add");
    const trigger = ui.form.getByRole("button", { name: "Add" });
    trigger.focus();
    fireEvent.click(trigger);
    fireEvent.click(within(await waitFor(() => body().getByRole("menu"))).getByRole("menuitem", { name: "Add folder…" }));
    const form = await waitFor(() => body().getByRole("dialog", { name: "Add a folder for this project" }));
    fireEvent.change(await waitFor(() => within(form).getByLabelText("Folder")), { target: { value: String.raw`C:\Demo\Docs` } });
    fireEvent.click(within(form).getByRole("button", { name: "Add folder" }));
    await waitFor(async () => expect((await ui.client.projects.repos.list({ projectId: ui.project.id })).items.map((repo) => repo.path)).toContain(String.raw`C:\Demo\Docs`));
    expect(projectAdd.mock.calls).toEqual([[{ projectId: ui.project.id, path: String.raw`C:\Demo\Docs` }]]);
    expect(chatAdd).not.toHaveBeenCalled();
    expect((await ui.client.workspace.folders.list()).items.map((folder) => folder.path)).not.toContain(String.raw`C:\Demo\Docs`);
  });
});

describe("the Folders modal in a chat", () => {
  test("keeps the chat list under the chat title", async () => {
    const ui = await chat(false);
    fireEvent.click(await waitFor(() => ui.view.container.querySelector<HTMLElement>("[data-slot=folders-chip]")!));
    const dialog = await waitFor(() => body().getByRole("dialog", { name: "Folders for this chat" }));
    // the chat list, not the library: each access select names this chat, and the line under the title says the list is the chat's
    await waitFor(() => within(dialog).getAllByLabelText(/^Access of .* in this chat$/));
    expect(within(dialog).getByText(/in this chat only/)).toBeTruthy();
  });
});

describe("the chip and the modal share one list", () => {
  test("opening the project's modal leaves the chip standing, with the project's folder and no access", async () => {
    const ui = await projectPage();
    const chip = () => ui.view.container.querySelector<HTMLElement>("[data-slot=folders-chip]");
    fireEvent.click(await waitFor(() => chip()!));
    const dialog = await waitFor(() => body().getByRole("dialog", { name: "Folders for this project" }));
    // a read by the modal (Refresh, or an Add or Remove, or the list going stale) refills the key the chip reads
    await waitFor(() => within(dialog).getByRole("button", { name: `Remove ${SHOP}` }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Refresh folders" }));
    await waitFor(() => expect(within(dialog).getByRole("button", { name: "Refresh folders" }).hasAttribute("disabled")).toBe(false));
    expect(chip()?.getAttribute("aria-label")).toBe(`Folders the model can reach: ${SHOP}`);
  });
});
