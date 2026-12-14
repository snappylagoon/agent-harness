import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { App } from "@agent-harness/app/App";
import type { Connection } from "@agent-harness/app/connection/Connect";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";

import { cleanup, fireEvent, render, waitFor, waitUntilGone, within } from "./Dom";

// The attachments dialog of the chat header: the same panels as the Attachments screen, over the chat. Registered by `Ui.test.tsx`.

const demoConnection = (): Connection => {
  const demo = createDemoBackend({ validate: true });
  return { mode: "demo", client: demo.client, label: "Demo data (in memory)", dispose: () => demo.client.close() };
};

/** A chat with the files `zoo.txt` (two parts) and `old.txt`, ready. */
async function seed(names: readonly string[] = ["zoo.txt", "old.txt"]) {
  const connection = demoConnection();
  const { session } = await connection.client.sessions.create({ title: "Pets" });
  for (const name of names) {
    const file = await connection.client.files.attach({ sessionId: session.id, name }, "lions\fgiraffes", { contentType: "text/plain" });
    await waitFor(async () => expect((await connection.client.files.get({ fileId: file.id })).ingestState).toBe("ready"), { timeout: 2000 });
  }
  window.location.hash = `#/sessions/${session.id}`;
  const view = render(<App connection={connection} />);
  const hash = `#/chats/sessions/${session.id}`; // the legacy address is replaced by the workspace address once the session resolved
  await waitFor(() => expect(window.location.hash).toBe(hash));
  return { connection, view, hash };
}

const body = () => within(document.body);
const openDialog = async (view: ReturnType<typeof render>) => {
  const button = await waitFor(() => view.getByRole("button", { name: /^Attachments/ }));
  button.focus(); // a click focuses its button in a browser, not in happy-dom
  fireEvent.click(button);
  return { button, dialog: await waitFor(() => body().getByRole("dialog", { name: "Attachments" })) };
};

export function attachmentsDialogTests(): void {
  describe("the attachments dialog of the chat", () => {
    beforeEach(() => {
      window.location.hash = "";
    });
    afterEach(() => cleanup());

    test("the header button opens a dialog and does not navigate", async () => {
      const { view, hash } = await seed();
      const { button } = await openDialog(view);
      expect(button.getAttribute("aria-haspopup")).toBe("dialog");
      expect(window.location.hash).toBe(hash);
    });

    test("the dialog lists the files of the session", async () => {
      const { view } = await seed();
      const { dialog } = await openDialog(view);
      await within(dialog).findByText("zoo.txt");
      expect(within(dialog).getByText("old.txt")).toBeTruthy();
      expect(within(dialog).getAllByText(/ready, 2 parts/)).toHaveLength(2);
    });

    test("the count on the button is the number of files, and none shows when there are none", async () => {
      const { view } = await seed();
      await waitFor(() => view.getByRole("button", { name: "Attachments, 2" }));
      cleanup();
      await seed([]);
      expect((await waitFor(() => body().getByRole("button", { name: "Attachments" }))).textContent).toBe("");
    });

    test("a file chosen in the dialog goes up and shows its progress", async () => {
      const { view, connection } = await seed([]);
      const { dialog } = await openDialog(view);
      fireEvent.drop(within(dialog).getByRole("group", { name: "Drop files here" }), { dataTransfer: { files: [new File(["a\fb"], "new.txt", { type: "text/plain" })] } });
      await waitFor(() => within(dialog).getByText("1 of 1 sent"));
      expect(within(dialog).getByRole("progressbar", { name: "Upload progress" }).getAttribute("aria-valuenow")).toBe("100");
      await waitFor(() => within(dialog).getByText(/ready, 2 parts/), { timeout: 3000 });
      expect((await connection.client.files.list({ sessionId: (await connection.client.sessions.list({})).items[0]!.id })).items).toHaveLength(1);
    });

    test("a file opens in the dialog at its parts, and Back returns to the list", async () => {
      const { view, hash } = await seed();
      const { dialog } = await openDialog(view);
      fireEvent.click(await within(dialog).findByText("zoo.txt"));
      const article = await within(dialog).findByRole("article", { name: "Page 1" });
      expect(within(article).getByText("lions")).toBeTruthy();
      fireEvent.click(within(dialog).getByText("Next"));
      await within(dialog).findByRole("article", { name: "Page 2" });
      expect(window.location.hash).toBe(hash);
      fireEvent.click(within(dialog).getByRole("button", { name: "Back" }));
      await within(dialog).findByRole("group", { name: "Drop files here" });
      expect(within(dialog).getByText("old.txt")).toBeTruthy();
    });

    test("delete asks first, then removes the file", async () => {
      const { view } = await seed();
      const { dialog } = await openDialog(view);
      fireEvent.click(await within(dialog).findByRole("button", { name: "Delete old.txt" }));
      const ask = await waitFor(() => body().getByRole("alertdialog", { name: "Delete old.txt?" }));
      fireEvent.click(within(ask).getByRole("button", { name: "Delete for good" }));
      await waitUntilGone(() => within(dialog).queryByText("old.txt"));
      expect(within(dialog).getByText("zoo.txt")).toBeTruthy();
    });

    test("Escape closes the dialog and the focus returns to the button", async () => {
      const { view } = await seed();
      const { button, dialog } = await openDialog(view);
      await within(dialog).findByText("zoo.txt");
      fireEvent.keyDown(dialog, { key: "Escape" });
      await waitUntilGone(() => body().queryByRole("dialog", { name: "Attachments" }));
      await waitFor(() => {
        if (document.activeElement !== button) {
          throw new Error("the focus is not on the button");
        }
      });
    });
  });
}
