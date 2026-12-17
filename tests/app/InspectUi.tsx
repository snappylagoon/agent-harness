import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { App } from "@agent-harness/app/App";
import type { Connection } from "@agent-harness/app/connection/Connect";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { closeInspect } from "@agent-harness/app/features/inspect/Inspect";

import { chat } from "./ComposerUi";
import { cleanup, fireEvent, render, waitFor, within } from "./Dom";

// Inspecting what the lists show: a skill's instructions, a tool's schemas, an MCP server's state and tools, in one dialog that any list opens.

const demoConnection = (): Connection => {
  const demo = createDemoBackend({ validate: true });
  return { mode: "demo", client: demo.client, label: "Demo data (in memory)", dispose: () => demo.client.close() };
};
const open = (hash: string) => {
  window.location.hash = hash;
  return render(<App connection={demoConnection()} />);
};
const dialog = () => waitFor(() => within(document.body).getByRole("dialog"));

export function inspectTests(): void {
  beforeEach(() => {
    window.location.hash = "";
  });
  afterEach(() => {
    closeInspect();
    cleanup();
  });

  describe("inspecting", () => {
    test("a skill from the Skills page shows how it is called and its instructions", async () => {
      const view = open("#/settings?tab=skills");
      fireEvent.click(await waitFor(() => view.getByRole("button", { name: "Inspect pdf-report" })));
      const one = within(await dialog());
      await waitFor(() => one.getByLabelText("The instructions"));
      expect(one.getByRole("heading", { name: "pdf-report" })).toBeTruthy();
      expect(within(one.getByRole("region", { name: "How it is called" })).getByText("$pdf-report")).toBeTruthy();
      expect(one.getByLabelText("The instructions").textContent).toContain("PDF");
      // the input it takes and the tool it names
      expect(one.getByText("title")).toBeTruthy();
      expect(one.getAllByText("file_write").length).toBeGreaterThan(0);
    });

    test("a tool from the Tools page shows the table of its input and says it returns text", async () => {
      const view = open("#/settings?tab=tools");
      fireEvent.click(await waitFor(() => view.getAllByRole("button", { name: "Inspect bash" })[0]!));
      const one = within(await dialog());
      const input = await waitFor(() => one.getByRole("table", { name: "Input properties" }));
      const path = input.querySelector<HTMLElement>("[data-property=command]")!;
      expect(path.textContent).toContain("required");
      expect(input.querySelector("[data-property=timeout_seconds]")!.textContent).toContain("Default: 120");
      expect(one.getByText("It returns text; it declares no structure.")).toBeTruthy();
      expect(one.getByLabelText("Input schema").textContent).toContain('"timeout_seconds"');
    });

    test("an MCP server from its page shows its state, address and tools; a tool opens, and Back returns to the server", async () => {
      const view = open("#/settings?tab=mcp");
      fireEvent.click(await waitFor(() => view.getByRole("button", { name: "Inspect docs" })));
      let one = within(await dialog());
      await waitFor(() => one.getByRole("list", { name: "Tools of docs" }));
      expect(one.getByText("https://mcp.docs.example.com/mcp")).toBeTruthy();
      expect(one.getByText("Connected")).toBeTruthy();
      fireEvent.click(one.getByRole("button", { name: "docs___search" }));
      await waitFor(() => within(document.body).getByRole("heading", { name: "docs___search" }));
      one = within(await dialog());
      // the tool's schemas, the server it belongs to, and the result this demo server declares
      await waitFor(() => one.getByRole("table", { name: "Input properties" }));
      expect(one.getByRole("button", { name: "MCP server docs" })).toBeTruthy();
      expect(one.getByRole("table", { name: "Result properties" })).toBeTruthy();
      fireEvent.click(one.getByRole("button", { name: "Back to docs" }));
      await waitFor(() => within(document.body).getByRole("list", { name: "Tools of docs" }));
    });

    test("a tool of an MCP server opens from the server's own row, and the server link in it goes there", async () => {
      const view = open("#/settings?tab=mcp");
      const row = await waitFor(() => view.getByRole("table", { name: "MCP servers list" }).querySelector<HTMLElement>("[data-server=docs]")!);
      fireEvent.click(within(row).getByText(/tools? \(/));
      fireEvent.click(within(row).getByRole("button", { name: "Inspect docs___fetch" }));
      const one = within(await dialog());
      await waitFor(() => one.getByRole("table", { name: "Input properties" }));
      fireEvent.click(one.getByRole("button", { name: "MCP server docs" }));
      await waitFor(() => within(document.body).getByRole("list", { name: "Tools of docs" }));
    });

    test("the composer's Skills list has an info button that opens the skill without choosing it", async () => {
      const ui = await chat(false);
      const trigger = ui.form.getByRole("button", { name: "Add" });
      trigger.focus();
      fireEvent.click(trigger);
      const menu = await waitFor(() => within(document.body).getByRole("menu"));
      fireEvent.click(within(menu).getByRole("menuitem", { name: /^Skills/ }));
      // the skills are a group inside the menu, loaded when it opens
      fireEvent.click(await waitFor(() => within(document.body).getByRole("button", { name: "Inspect release-notes" })));
      const one = within(await dialog());
      await waitFor(() => one.getByLabelText("The instructions"));
      expect(one.getByRole("heading", { name: "release-notes" })).toBeTruthy();
      // nothing was put in the message box, and the menu is closed
      expect((ui.box as HTMLTextAreaElement).value).toBe("");
      await waitFor(() => expect(within(document.body).queryByRole("menu")).toBeNull());
    });

    test("a skill that is gone says why, not a blank dialog", async () => {
      const view = open("#/settings?tab=skills");
      await waitFor(() => view.getByRole("button", { name: "Inspect pdf-report" }));
      const { inspect } = await import("@agent-harness/app/features/inspect/Inspect");
      inspect({ kind: "skill", name: "no-such-skill" });
      const one = within(await dialog());
      await waitFor(() => one.getByRole("alert"));
      expect(one.getByRole("alert").textContent).toContain("no-such-skill");
    });
  });
}
