import { afterEach, describe, expect, test } from "bun:test";

import { App } from "@agent-harness/app/App";
import type { Connection } from "@agent-harness/app/connection/Connect";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";

import { cleanup, fireEvent, render, waitFor, waitUntilGone, within } from "./Dom";

// The Agents tab of the settings screen in the DOM, on the demo world: the list with origin badges, the editor (a form and the YAML of the same document,
// read-only for a shipped agent), New agent, Import, Export and Delete. Registered by `Ui.test.tsx`.

const connect = (): Connection => {
  const demo = createDemoBackend({ validate: true });
  return { mode: "demo", client: demo.client, label: "Demo data (in memory)", dispose: () => demo.client.close() };
};

async function openAgents(connection: Connection) {
  window.location.hash = "#/settings";
  const view = render(<App connection={connection} />);
  fireEvent.click(await waitFor(() => view.getByRole("tab", { name: "Agents" })));
  const region = await waitFor(() => view.getByRole("region", { name: "Agents" }));
  await waitFor(() => within(region).getByText("release-notes-writer"));
  const dialog = (): HTMLElement => within(document.body).getByRole("dialog");
  return {
    view,
    region,
    row: (id: string): HTMLElement | null => region.querySelector(`[data-agent="${id}"]`),
    dialog,
    /** The button of a dialog, by name. */
    press: (name: string | RegExp): void => void fireEvent.click(within(dialog()).getByRole("button", { name })),
    closed: (): Promise<void> => waitUntilGone(() => document.body.querySelector("[data-slot='dialog-content']")),
  };
}

const IMPORTED = "version: 1\nagent: imported-one\ndescription: Comes from a file\ninstructions: Do the thing.\nskills: [ghost-skill]\nmcp: [github]\n";

export function agentsSettingsTests(): void {
  describe("the Agents tab", () => {
    afterEach(() => {
      cleanup();
      window.localStorage.clear();
    });

    test.each([
      ["a shipped agent", "code-reviewer", "shipped", "View", false],
      ["a user agent", "release-notes-writer", "user", "Edit", true],
      ["a bundle agent", "acme:triage", "bundle acme", "View", false],
    ])("%s is listed with its origin; only the user's can be deleted", async (_name, id, origin, open, deletable) => {
      const ui = await openAgents(connect());
      const row = ui.row(id)!;
      expect(within(row).getByText(origin)).toBeTruthy();
      expect(within(row).getByRole("button", { name: `${open} ${id}` })).toBeTruthy();
      expect(within(row).queryByRole("button", { name: `Delete ${id}` }) !== null).toBe(deletable);
    });

    test("an agent that needs what this machine lacks says so, and the search narrows by name or by what it names", async () => {
      const ui = await openAgents(connect());
      expect(within(ui.row("release-notes-writer")!).getByText("Missing on this machine")).toBeTruthy();
      expect(within(ui.row("code-reviewer")!).queryByText("Missing on this machine")).toBeNull();
      fireEvent.change(within(ui.region).getByLabelText("Search agents"), { target: { value: "github" } });
      await waitUntilGone(() => ui.row("code-reviewer"));
      expect(ui.row("release-notes-writer")).toBeTruthy();
    });

    test("a shipped agent opens read-only; Duplicate to edit makes a copy under a free name that Save adds", async () => {
      const ui = await openAgents(connect());
      fireEvent.click(within(ui.row("code-reviewer")!).getByRole("button", { name: "View code-reviewer" }));
      await waitFor(() => ui.dialog());
      expect((within(ui.dialog()).getByLabelText("Name") as HTMLInputElement).readOnly).toBe(true);
      expect(within(ui.dialog()).queryByRole("button", { name: "Save agent" })).toBeNull();
      ui.press("Duplicate to edit");
      await waitFor(() => expect((within(ui.dialog()).getByLabelText("Name") as HTMLInputElement).value).toBe("code-reviewer-copy"));
      ui.press("Save agent");
      await ui.closed();
      await waitFor(() => expect(ui.row("code-reviewer-copy")).toBeTruthy());
      expect(within(ui.row("code-reviewer-copy")!).getByText("user")).toBeTruthy();
    });

    test("New agent: a file that does not read says which key, a good one is saved, and a taken name is refused", async () => {
      const ui = await openAgents(connect());
      fireEvent.click(within(ui.region).getByRole("button", { name: "New agent" }));
      await waitFor(() => ui.dialog());
      const fill = (label: string, value: string): void => void fireEvent.change(within(ui.dialog()).getByLabelText(label), { target: { value } });
      fill("Name", "Bad Name");
      ui.press("Save agent");
      await waitFor(() => within(ui.dialog()).getByRole("alert"));
      expect(within(ui.dialog()).getByRole("alert").textContent).toContain("agent:");
      fill("Name", "release-notes-writer");
      fill("Description", "A twin");
      fill("Instructions", "Do it.");
      ui.press("Save agent");
      await waitFor(() => expect(within(ui.dialog()).getByRole("alert").textContent).toContain("already exists"));
      fill("Name", "fresh-agent");
      ui.press("Save agent");
      await ui.closed();
      await waitFor(() => expect(ui.row("fresh-agent")).toBeTruthy());
    });

    test("the form chooses the model and the entities from lists, and a name the machine lacks stays as a warning chip", async () => {
      const ui = await openAgents(connect());
      fireEvent.click(within(ui.row("release-notes-writer")!).getByRole("button", { name: "Edit release-notes-writer" }));
      await waitFor(() => ui.dialog());
      expect(within(ui.dialog()).getByRole("button", { name: "Model" })).toBeTruthy();
      expect(within(ui.dialog()).getByRole("combobox", { name: "MCP servers" })).toBeTruthy();
      const chip = await waitFor(() => {
        const found = ui.dialog().querySelector("[data-chip='github'][data-unknown]");
        if (found === null) {
          throw new Error("no warning chip yet");
        }
        return found;
      });
      expect(chip.textContent).toContain("github");
    });

    test("the YAML view shows the same document as the form, and an edit there comes back to the form", async () => {
      const ui = await openAgents(connect());
      fireEvent.click(within(ui.row("release-notes-writer")!).getByRole("button", { name: "Edit release-notes-writer" }));
      await waitFor(() => ui.dialog());
      expect(within(ui.dialog()).getByRole("region", { name: "Needs on this machine" }).textContent).toContain("github");
      ui.press("YAML");
      const yaml = (await waitFor(() => within(ui.dialog()).getByLabelText("Agent YAML"))) as HTMLTextAreaElement;
      expect(yaml.value).toContain("agent: release-notes-writer");
      fireEvent.change(yaml, { target: { value: yaml.value.replace("Writes release notes", "Drafts release notes") } });
      ui.press("Form");
      await waitFor(() => expect((within(ui.dialog()).getByLabelText("Description") as HTMLInputElement).value).toContain("Drafts release notes"));
    });

    test("Import checks the text first and lists what is missing; nothing is written until Save, and a taken name cannot be saved", async () => {
      const ui = await openAgents(connect());
      fireEvent.click(within(ui.region).getByRole("button", { name: "Import" }));
      await waitFor(() => ui.dialog());
      const box = within(ui.dialog()).getByLabelText("Agent YAML to import");
      fireEvent.change(box, { target: { value: "agent: x\nlimits: { maxStep: 1 }\n" } });
      ui.press("Check");
      await waitFor(() => within(ui.dialog()).getByRole("alert", { name: "Problems in the file" }));
      expect(within(ui.dialog()).getByRole("alert", { name: "Problems in the file" }).textContent).toContain("limits.maxStep");
      fireEvent.change(box, { target: { value: IMPORTED } });
      ui.press("Check");
      const panel = await waitFor(() => within(ui.dialog()).getByRole("region", { name: "Needs on this machine" }));
      expect(panel.textContent).toContain("ghost-skill");
      expect(panel.textContent).toContain("github");
      expect(ui.row("imported-one")).toBeNull();
      ui.press("Save to my agents");
      await ui.closed();
      await waitFor(() => expect(ui.row("imported-one")).toBeTruthy());
      // the same text again: the name is taken, and Save is off
      fireEvent.click(within(ui.region).getByRole("button", { name: "Import" }));
      await waitFor(() => ui.dialog());
      fireEvent.change(within(ui.dialog()).getByLabelText("Agent YAML to import"), { target: { value: IMPORTED } });
      ui.press("Check");
      await waitFor(() => expect(within(ui.dialog()).getByRole("alert").textContent).toContain("already exists"));
      expect((within(ui.dialog()).getByRole("button", { name: "Save to my agents" }) as HTMLButtonElement).disabled).toBe(true);
    });

    test("a skill of a bundle that is not installed is listed with a way to the Skills tab, and nothing is installed for the person", async () => {
      const ui = await openAgents(connect());
      fireEvent.click(within(ui.region).getByRole("button", { name: "Import" }));
      await waitFor(() => ui.dialog());
      fireEvent.change(within(ui.dialog()).getByLabelText("Agent YAML to import"), { target: { value: IMPORTED.replace("ghost-skill", "acme-kit:style") } });
      ui.press("Check");
      const panel = await waitFor(() => within(ui.dialog()).getByRole("region", { name: "Needs on this machine" }));
      expect(within(panel).getByLabelText("Skills of a bundle").textContent).toContain("acme-kit:style");
      fireEvent.click(within(panel).getByRole("button", { name: "Open Skills to add it" }));
      await waitFor(() => expect(window.location.hash).toContain("tab=skills"));
    });

    test("Export gives the YAML, and Include skills writes the skills it names inside it", async () => {
      const ui = await openAgents(connect());
      fireEvent.click(within(ui.row("release-notes-writer")!).getByRole("button", { name: "Export release-notes-writer" }));
      const text = (): string => (within(ui.dialog()).getByLabelText("Exported YAML") as HTMLTextAreaElement).value;
      await waitFor(() => expect(text()).toContain("agent: release-notes-writer"));
      expect(text()).not.toContain("body:");
      fireEvent.click(within(ui.dialog()).getByRole("switch", { name: "Include skills" }));
      await waitFor(() => expect(text()).toContain("body:"));
      expect(within(ui.dialog()).getByRole("button", { name: "Copy YAML" })).toBeTruthy();
      expect(within(ui.dialog()).getByRole("button", { name: "Download" })).toBeTruthy();
    });

    test("Delete asks first, and the agent leaves the list", async () => {
      const ui = await openAgents(connect());
      fireEvent.click(within(ui.row("release-notes-writer")!).getByRole("button", { name: "Delete release-notes-writer" }));
      const confirm = await waitFor(() => within(document.body).getByRole("alertdialog"));
      fireEvent.click(within(confirm).getByRole("button", { name: "Keep it" }));
      await waitUntilGone(() => within(document.body).queryByRole("alertdialog"));
      expect(ui.row("release-notes-writer")).toBeTruthy();
      fireEvent.click(within(ui.row("release-notes-writer")!).getByRole("button", { name: "Delete release-notes-writer" }));
      fireEvent.click(within(await waitFor(() => within(document.body).getByRole("alertdialog"))).getByRole("button", { name: "Delete" }));
      await waitFor(() => expect(ui.row("release-notes-writer")).toBeNull());
    });

    test.each([
      ["List view", "code-reviewer", "View"],
      ["List view", "release-notes-writer", "Edit"],
      ["Grid view", "code-reviewer", "View"],
      ["Grid view", "release-notes-writer", "Edit"],
    ])("%s: a click on the row or card of %s opens the same dialog as its %s button, Export and Delete do not", async (view, id, open) => {
      const ui = await openAgents(connect());
      fireEvent.click(within(ui.region).getByRole("button", { name: view }));
      const row = await waitFor(() => ui.row(id)!);
      fireEvent.click(within(row).getByRole("button", { name: `Export ${id}` }));
      await waitFor(() => within(ui.dialog()).getByText(/^Export /));
      expect(within(ui.dialog()).queryByLabelText("Name")).toBeNull();
      fireEvent.keyDown(ui.dialog(), { key: "Escape" });
      await ui.closed();
      if (open === "Edit") {
        fireEvent.click(within(row).getByRole("button", { name: `Delete ${id}` }));
        fireEvent.click(within(await waitFor(() => within(document.body).getByRole("alertdialog"))).getByRole("button", { name: "Keep it" }));
        await waitUntilGone(() => document.body.querySelector("[role='alertdialog']"));
      }
      expect(document.body.querySelector("[data-slot='dialog-content']")).toBeNull();
      fireEvent.click(row.querySelector("p, td:nth-child(2)")!);
      await waitFor(() => ui.dialog());
      const name = await waitFor(() => within(ui.dialog()).getByLabelText("Name") as HTMLInputElement);
      expect(name.readOnly).toBe(open === "View");
    });

    test("the table header sits in the locked header box of ScrollPages", async () => {
      const ui = await openAgents(connect());
      const table = within(ui.region).getByRole("table", { name: "Agents list" });
      expect(table.closest("[data-slot=scroll-pages]")!.className).toContain("[&_[data-slot=table-header]_th]:sticky");
    });
  });
}
