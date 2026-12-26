import { afterEach, describe, expect, test } from "bun:test";

import { App } from "@agent-harness/app/App";
import type { Connection } from "@agent-harness/app/connection/Connect";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { AgentError } from "@agent-harness/client-sdk";

import { cleanup, fireEvent, render, waitFor, waitUntilGone, within } from "./Dom";


const connect = (unavailable = false): Connection => {
  const demo = createDemoBackend({ validate: true });
  const client = unavailable
    ? new Proxy(demo.client, {
        get: (target, key) =>
          key === "userPrompts" ? { ...target.userPrompts, list: async () => Promise.reject(new AgentError({ code: "user_prompts_not_configured", message: "no prompts folder", status: 501 })) } : Reflect.get(target, key),
      })
    : demo.client;
  return { mode: "demo", client, label: "Demo data (in memory)", dispose: () => demo.client.close() };
};

async function openPrompts(connection: Connection) {
  window.location.hash = "#/settings";
  const view = render(<App connection={connection} />);
  fireEvent.click(await waitFor(() => view.getByRole("tab", { name: "Prompts" })));
  const region = await waitFor(() => view.getByRole("region", { name: "Prompts" }));
  const dialog = (): HTMLElement => within(document.body).getByRole("dialog");
  return {
    view,
    region,
    row: (name: string): HTMLElement | null => region.querySelector(`[data-command="${name}"]`),
    dialog,
    press: (name: string | RegExp): void => void fireEvent.click(within(dialog()).getByRole("button", { name })),
    fill: (label: string, value: string): void => void fireEvent.change(within(dialog()).getByLabelText(label), { target: { value } }),
    closed: (): Promise<void> => waitUntilGone(() => document.body.querySelector("[data-slot='dialog-content']")),
  };
}

type Ui = Awaited<ReturnType<typeof openPrompts>>;

async function listed(connection: Connection = connect()): Promise<Ui> {
  const ui = await openPrompts(connection);
  await waitFor(() => expect(ui.row("review")).toBeTruthy());
  return ui;
}

const IMPORTED = "---\nname: imported-one\ndescription: Comes from a file\narguments: [topic]\n---\nWrite about $topic in two lines.\n";

export function promptLibraryTests(): void {
  describe("the Prompts tab", () => {
    afterEach(() => {
      cleanup();
      window.localStorage.clear();
    });

    test.each([
      ["a shipped example", "review", "Shipped", "View", false],
      ["a prompt of the person's own", "release-notes", "Mine", "Edit", true],
      ["a prompt of a working folder", "triage", "Workspace", "View", false],
    ])("%s is listed with its origin; only the person's own can be deleted", async (_what, name, origin, open, deletable) => {
      const ui = await listed();
      const row = ui.row(name)!;
      expect(within(row).getByText(origin)).toBeTruthy();
      expect(within(row).getByRole("button", { name: `${open} ${name}` })).toBeTruthy();
      expect(within(row).queryByRole("button", { name: `Delete ${name}` }) !== null).toBe(deletable);
      expect(within(row).queryByRole("button", { name: `Duplicate ${name} to edit` }) !== null).toBe(!deletable);
    });

    test("only prompts are listed, and the Origin filter and the search narrow them", async () => {
      const ui = await listed();
      expect(ui.row("help")).toBeNull();
      expect(ui.row("stop")).toBeNull();
      fireEvent.click(within(within(ui.region).getByRole("group", { name: "Origin" })).getByRole("button", { name: "Mine" }));
      await waitUntilGone(() => ui.row("review"));
      expect(ui.row("release-notes")).toBeTruthy();
      fireEvent.click(within(within(ui.region).getByRole("group", { name: "Origin" })).getByRole("button", { name: "All" }));
      fireEvent.change(within(ui.region).getByLabelText("Search prompts"), { target: { value: "focus" } });
      await waitUntilGone(() => ui.row("release-notes"));
      expect(ui.row("review")).toBeTruthy();
    });

    test("New prompt: a text that is empty says so and Save is off; a good one is saved and listed", async () => {
      const ui = await listed();
      fireEvent.click(within(ui.region).getByRole("button", { name: "New prompt" }));
      await waitFor(() => ui.dialog());
      expect((within(ui.dialog()).getByRole("button", { name: "Save prompt" }) as HTMLButtonElement).disabled).toBe(true);
      ui.fill("Name", "fresh-one");
      await waitFor(() => expect(within(ui.dialog()).getByRole("alert", { name: "Problems in the prompt" }).textContent).toContain("The text of the prompt is empty."));
      expect((within(ui.dialog()).getByRole("button", { name: "Save prompt" }) as HTMLButtonElement).disabled).toBe(true);
      ui.fill("Text", "Say hello to $who.");
      await waitFor(() => expect((within(ui.dialog()).getByRole("button", { name: "Save prompt" }) as HTMLButtonElement).disabled).toBe(false));
      expect(within(ui.dialog()).getByRole("status", { name: "Notes on the prompt" }).textContent).toContain("$who");
      ui.press("Save prompt");
      await ui.closed();
      await waitFor(() => expect(ui.row("fresh-one")).toBeTruthy());
      expect(within(ui.row("fresh-one")!).getByText("Mine")).toBeTruthy();
    });

    test("a missing required placeholder blocks Save until the body uses it", async () => {
      const ui = await listed();
      fireEvent.click(within(ui.region).getByRole("button", { name: "New prompt" }));
      await waitFor(() => ui.dialog());
      ui.press("YAML");
      ui.fill("Prompt file", "---\nname: brief\narguments:\n  - name: topic\n    required: true\n---\nDiscuss $$topic.");
      const dialog = within(ui.dialog());
      const save = dialog.getByRole("button", { name: "Save prompt" }) as HTMLButtonElement;
      expect(save.disabled).toBe(true);
      ui.press("Form");
      expect(dialog.getByRole("alert", { name: "Problems in the prompt" }).textContent).toContain("Add $topic");
      ui.fill("Text", "Discuss $topic.");
      expect(dialog.queryByRole("alert", { name: "Problems in the prompt" })).toBeNull();
      expect(save.disabled).toBe(false);
    });

    test("a name that is taken is refused by the host, and its message is shown under the editor", async () => {
      const ui = await listed();
      fireEvent.click(within(ui.region).getByRole("button", { name: "New prompt" }));
      await waitFor(() => ui.dialog());
      ui.fill("Name", "release-notes");
      ui.fill("Text", "Again.");
      ui.press("Save prompt");
      await waitFor(() => expect(within(ui.dialog()).getByRole("alert").textContent).toContain("already exists"));
    });

    test("a shipped prompt opens read-only; Duplicate to edit makes a copy under a free name that Save adds", async () => {
      const ui = await listed();
      fireEvent.click(within(ui.row("review")!).getByRole("button", { name: "View review" }));
      await waitFor(() => ui.dialog());
      expect((await waitFor(() => within(ui.dialog()).getByLabelText("Name"))) as HTMLInputElement).toHaveProperty("readOnly", true);
      expect(within(ui.dialog()).queryByRole("button", { name: "Save prompt" })).toBeNull();
      ui.press("Duplicate to edit");
      await waitFor(() => expect((within(ui.dialog()).getByLabelText("Name") as HTMLInputElement).value).toBe("review-copy"));
      expect((within(ui.dialog()).getByLabelText("Text") as HTMLTextAreaElement).value).toContain("Review the changes");
      ui.press("Save prompt");
      await ui.closed();
      await waitFor(() => expect(ui.row("review-copy")).toBeTruthy());
    });

    test("the row's Duplicate to edit opens the New dialog filled from the shipped file", async () => {
      const ui = await listed();
      fireEvent.click(within(ui.row("review")!).getByRole("button", { name: "Duplicate review to edit" }));
      await waitFor(() => expect((within(ui.dialog()).getByLabelText("Name") as HTMLInputElement).value).toBe("review-copy"));
      expect(within(ui.dialog()).getByText("New prompt")).toBeTruthy();
    });

    test("the whole file shows the same document as the form, and an edit there comes back to the form", async () => {
      const ui = await listed();
      fireEvent.click(within(ui.row("release-notes")!).getByRole("button", { name: "Edit release-notes" }));
      await waitFor(() => expect((within(ui.dialog()).getByLabelText("Name") as HTMLInputElement).value).toBe("release-notes"));
      ui.press("YAML");
      const file = (await waitFor(() => within(ui.dialog()).getByLabelText("Prompt file"))) as HTMLTextAreaElement;
      expect(file.value).toContain("name: release-notes");
      fireEvent.change(file, { target: { value: file.value.replace("Draft release notes", "Write release notes") } });
      ui.press("Form");
      await waitFor(() => expect((within(ui.dialog()).getByLabelText("Description") as HTMLInputElement).value).toContain("Write release notes"));
    });

    test("a key a prompt of one's own may not carry is refused in the file, and the file cannot become the form", async () => {
      const ui = await listed();
      fireEvent.click(within(ui.region).getByRole("button", { name: "New prompt" }));
      await waitFor(() => ui.dialog());
      ui.fill("Name", "x");
      ui.fill("Text", "y");
      ui.press("YAML");
      const file = await waitFor(() => within(ui.dialog()).getByLabelText("Prompt file"));
      fireEvent.change(file, { target: { value: "---\nname: x\nmodel: big\n---\ny\n" } });
      await waitFor(() => expect(within(ui.dialog()).getByRole("alert", { name: "Problems in the prompt" }).textContent).toContain("model is not allowed"));
      expect((within(ui.dialog()).getByRole("button", { name: "Save prompt" }) as HTMLButtonElement).disabled).toBe(true);
      ui.press("Form");
      expect(within(ui.dialog()).queryByLabelText("Name")).toBeNull();
    });

    test("Import checks the text first and shows the prompt's text; nothing is written until Save, and a taken name cannot be saved", async () => {
      const ui = await listed();
      fireEvent.click(within(ui.region).getByRole("button", { name: "Import" }));
      await waitFor(() => ui.dialog());
      const box = within(ui.dialog()).getByLabelText("Prompt file to import");
      fireEvent.change(box, { target: { value: "---\nname: x\nmodel: big\n---\ny\n" } });
      ui.press("Check");
      await waitFor(() => expect(within(ui.dialog()).getByRole("alert", { name: "Problems in the file" }).textContent).toContain("model is not allowed"));
      fireEvent.change(box, { target: { value: IMPORTED } });
      ui.press("Check");
      const section = await waitFor(() => within(ui.dialog()).getByRole("region", { name: "Import check" }));
      expect((within(section).getByLabelText("Text of the prompt") as HTMLTextAreaElement).value).toContain("Write about $topic in two lines.");
      expect(ui.row("imported-one")).toBeNull();
      ui.press("Save to my prompts");
      await ui.closed();
      await waitFor(() => expect(ui.row("imported-one")).toBeTruthy());
      fireEvent.click(within(ui.region).getByRole("button", { name: "Import" }));
      await waitFor(() => ui.dialog());
      fireEvent.change(within(ui.dialog()).getByLabelText("Prompt file to import"), { target: { value: IMPORTED } });
      ui.press("Check");
      await waitFor(() => expect(within(ui.dialog()).getByRole("alert").textContent).toContain("already exists"));
      expect((within(ui.dialog()).getByRole("button", { name: "Save to my prompts" }) as HTMLButtonElement).disabled).toBe(true);
    });

    test("Export gives the file to copy or to download as <name>.md", async () => {
      const ui = await listed();
      fireEvent.click(within(ui.row("release-notes")!).getByRole("button", { name: "Export release-notes" }));
      await waitFor(() => expect((within(ui.dialog()).getByLabelText("Exported prompt") as HTMLTextAreaElement).value).toContain("name: release-notes"));
      expect(within(ui.dialog()).getByRole("button", { name: "Copy" })).toBeTruthy();
      expect(within(ui.dialog()).getByRole("button", { name: "Download release-notes.md" })).toBeTruthy();
    });

    test("Delete asks first, and the prompt leaves the list", async () => {
      const ui = await listed();
      fireEvent.click(within(ui.row("release-notes")!).getByRole("button", { name: "Delete release-notes" }));
      const confirm = await waitFor(() => within(document.body).getByRole("alertdialog"));
      fireEvent.click(within(confirm).getByRole("button", { name: "Keep it" }));
      await waitUntilGone(() => within(document.body).queryByRole("alertdialog"));
      expect(ui.row("release-notes")).toBeTruthy();
      fireEvent.click(within(ui.row("release-notes")!).getByRole("button", { name: "Delete release-notes" }));
      fireEvent.click(within(await waitFor(() => within(document.body).getByRole("alertdialog"))).getByRole("button", { name: "Delete" }));
      await waitUntilGone(() => ui.row("release-notes"));
    });

    test("a host with no folder for the person's prompts says Prompts are not set up, and New and Import are off", async () => {
      const ui = await openPrompts(connect(true));
      await waitFor(() => within(ui.region).getByText("Prompts are not set up"));
      expect((within(ui.region).getByRole("button", { name: "New prompt" }) as HTMLButtonElement).disabled).toBe(true);
      expect((within(ui.region).getByRole("button", { name: "Import" }) as HTMLButtonElement).disabled).toBe(true);
    });

    test.each([
      ["List view", "review", "View"],
      ["List view", "release-notes", "Edit"],
      ["Grid view", "review", "View"],
      ["Grid view", "release-notes", "Edit"],
    ])("%s: a click on the row or card of %s opens the same dialog as its %s button, Export and Delete do not", async (view, name, open) => {
      const ui = await listed();
      fireEvent.click(within(ui.region).getByRole("button", { name: view }));
      const row = await waitFor(() => ui.row(name)!);
      fireEvent.click(within(row).getByRole("button", { name: `Export ${name}` }));
      await waitFor(() => within(ui.dialog()).getByText(/^Export /));
      expect(within(ui.dialog()).queryByLabelText("Name")).toBeNull();
      fireEvent.keyDown(ui.dialog(), { key: "Escape" });
      await ui.closed();
      if (open === "Edit") {
        fireEvent.click(within(row).getByRole("button", { name: `Delete ${name}` }));
        fireEvent.click(within(await waitFor(() => within(document.body).getByRole("alertdialog"))).getByRole("button", { name: "Keep it" }));
        await waitUntilGone(() => document.body.querySelector("[role='alertdialog']"));
      }
      expect(document.body.querySelector("[data-slot='dialog-content']")).toBeNull();
      fireEvent.click(row.querySelector("p, td:nth-child(2)")!);
      await waitFor(() => ui.dialog());
      const field = await waitFor(() => within(ui.dialog()).getByLabelText("Name") as HTMLInputElement);
      expect(field.readOnly).toBe(open === "View");
    });


    test("the table header sits in the locked header box of ScrollPages", async () => {
      const ui = await listed();
      const table = within(ui.region).getByRole("table", { name: "Prompts list" });
      expect(table.closest("[data-slot=scroll-pages]")!.className).toContain("[&_[data-slot=table-header]_th]:sticky");
    });
  });
}
