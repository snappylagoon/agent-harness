import { afterEach, beforeAll, beforeEach, describe, expect, setDefaultTimeout, spyOn, test } from "bun:test";

// Dom.ts installs happy-dom: it must be evaluated before React DOM and Base UI load.
import { cleanup, fireEvent, releaseDom, render, waitFor, within } from "./Dom";

import { App } from "@agent-harness/app/App";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";

// The project's Add folder form offers the folders other projects share (docs/APP.md, "Composer modals").

releaseDom();
setDefaultTimeout(30_000);
beforeAll(async () => {
  await Promise.all([
    ...["chat/ChatScreen", "sessions/NewSessionScreen", "settings/SettingsScreen"].map((screen) => import(`@agent-harness/app/screens/${screen}`)),
    import("@agent-harness/app/features/chat/PlusLists"),
    import("@agent-harness/app/features/layout/DockviewView"),
    import("@agent-harness/app/features/settings/ProjectFoldersTab"),
  ]);
}, 60_000);
beforeEach(() => {
  window.location.hash = "";
});
afterEach(() => cleanup());

const S = String.raw`C:\Demo\Shop`;
const S2 = String.raw`C:\Demo\Other`;
const X = String.raw`C:\Demo\Shared`;
const body = () => within(document.body);

/** Projects Shop (S, X), Docs (X) and Other (S2); the Add folder form of the chosen one open. */
async function addForm(open: "Shop" | "Other") {
  const demo = createDemoBackend({ validate: true });
  const client = demo.client;
  const shop = await client.projects.create({ name: "Shop", repos: [S, X] });
  await client.projects.create({ name: "Docs", repos: [X] });
  const other = await client.projects.create({ name: "Other", repos: [S2] });
  window.location.hash = `#/projects/${(open === "Shop" ? shop : other).id}/new`;
  const view = render(<App connection={{ mode: "demo", client, label: "Demo data (in memory)", dispose: () => client.close() }} />);
  const box = await waitFor(() => view.getByLabelText("Message") as HTMLTextAreaElement, { timeout: 5000 });
  const trigger = within(box.closest("form")!).getByRole("button", { name: "Add" });
  trigger.focus();
  fireEvent.click(trigger);
  fireEvent.click(within(await waitFor(() => body().getByRole("menu"))).getByRole("menuitem", { name: "Add folder…" }));
  const dialog = await waitFor(() => body().getByRole("dialog", { name: "Add a folder for this project" }));
  return { client, other, dialog: within(dialog) };
}

describe("the shared-folder picker in a project's Add folder form", () => {
  test("lists a folder other projects share, with their names", async () => {
    const ui = await addForm("Other");
    const row = await waitFor(() => ui.dialog.getByRole("button", { name: `Use ${X}` }));
    expect(row.textContent).toContain("used by Shop, Docs");
    expect(ui.dialog.getByRole("region", { name: "Folders other projects share" })).toBeDefined();
  });

  test("clicking a row fills the Folder input and Add uses projects.repos.add", async () => {
    const ui = await addForm("Other");
    const projectAdd = spyOn(ui.client.projects.repos, "add");
    const chatAdd = spyOn(ui.client.workspace.folders, "add");
    fireEvent.click(await waitFor(() => ui.dialog.getByRole("button", { name: `Use ${X}` })));
    expect((ui.dialog.getByLabelText("Folder") as HTMLInputElement).value).toBe(X);
    fireEvent.click(ui.dialog.getByRole("button", { name: "Add folder" }));
    await waitFor(() => expect(projectAdd.mock.calls).toEqual([[{ projectId: ui.other.id, path: X }]]));
    expect(chatAdd).not.toHaveBeenCalled();
  });

  test("a folder the open project already holds is not offered, and the section is absent", async () => {
    const ui = await addForm("Shop");
    await waitFor(() => ui.dialog.getByLabelText("Folder"));
    // the list is read once the form shows: wait for the query, then look
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(ui.dialog.queryByRole("region", { name: "Folders other projects share" })).toBeNull();
    expect(ui.dialog.queryByRole("button", { name: `Use ${X}` })).toBeNull();
  });
});
