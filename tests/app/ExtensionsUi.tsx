import { afterEach, describe, expect, test } from "bun:test";

import { App } from "@agent-harness/app/App";
import type { Connection } from "@agent-harness/app/connection/Connect";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { resetSession } from "@agent-harness/app/slots/Session";

import { cleanup, fireEvent, render, waitFor, within } from "./Dom";

// The Extensions tab of the settings screen, on the demo world: the installed UI plugins with their status, the files the host refused, what this
// app cannot show, Disable and the preview toggle. Registered by `Ui.test.tsx`.

const WAIT = { timeout: 3000 };

const world = (refusals: readonly { owner: string; path: string; message: string; plugin?: string }[] = [], installed?: readonly never[]) => {
  const demo = createDemoBackend({ validate: true });
  if (installed !== undefined) {
    demo.setPlugins(installed);
  }
  const list = demo.client.ui.contributions.list;
  const client = { ...demo.client, ui: { ...demo.client.ui, contributions: { list: async (params: Parameters<typeof list>[0]) => ({ ...(await list(params)), refusals }) } } } as unknown as Connection["client"];
  const connection: Connection = { mode: "demo", client, label: "Demo data (in memory)", dispose: () => demo.client.close() };
  window.location.hash = "#/settings?tab=extensions";
  return { demo, view: render(<App connection={connection} />) };
};

/** The row of a plugin, once the list has loaded. */
const rowOf = async (view: ReturnType<typeof render>, id: string): Promise<HTMLElement> => {
  await waitFor(() => expect(view.container.querySelector(`[data-ui-plugin=${id}]`)).not.toBeNull(), WAIT);
  return view.container.querySelector<HTMLElement>(`[data-ui-plugin=${id}]`)!;
};

/** Cheap lookups by selector: a role query over this page (dozens of rows) is far slower than the tests need. */
const switchOf = (label: string): string => `[role=switch][aria-label="${label}"]`;
const found = async (view: ReturnType<typeof render>, selector: string): Promise<HTMLElement> => {
  await waitFor(() => expect(view.container.querySelector(selector)).not.toBeNull(), WAIT);
  return view.container.querySelector<HTMLElement>(selector)!;
};

export function extensionsTests(): void {
  afterEach(() => {
    cleanup();
    resetSession();
  });

  describe("the Extensions tab", () => {
    test("lists the plugins with status and last error, and the files the host refused", async () => {
      const { view } = world([{ owner: "ui-plugins", path: "acme-board/ui.plugin.json", message: "entry acme-board.panel: bad order", plugin: "acme-board" }]);
      const active = await rowOf(view, "acme-board");
      expect(active.getAttribute("data-status")).toBe("active");
      expect(view.getByText(/Last error: entry old-notes\.note/)).toBeTruthy();
      const refusal = within(view.getByRole("list", { name: "Refusals" }));
      expect(refusal.getByText(/bad order/)).toBeTruthy();
    });

    test("the plugins are grouped by origin: yours, then the shipped ones", async () => {
      const { view } = world();
      await rowOf(view, "acme-board");
      expect((await rowOf(view, "acme-board")).closest("section")?.getAttribute("aria-label")).toBe("Yours");
      const storage = await found(view, "[data-system-plugin=storage]");
      expect(storage.getAttribute("data-origin")).toBe("builtin");
      expect(storage.closest("section")?.getAttribute("aria-label")).toBe("Built-in");
    });

    test("the switch of a plugin of yours turns it off through the host, and the row stays", async () => {
      const { demo, view } = world();
      await rowOf(view, "acme-board");
      const toggle = await found(view, switchOf("Enable Acme board"));
      expect(toggle.getAttribute("aria-checked")).toBe("true");
      fireEvent.click(toggle);
      await waitFor(() => expect(view.container.querySelector("[data-ui-plugin=acme-board]")?.getAttribute("data-status")).toBe("disabled"), WAIT);
      expect(demo.calls.find((call) => call.method === "ui.plugins.set_status")?.params).toEqual({ id: "acme-board", status: "disabled" });
      await waitFor(() => expect(view.container.querySelector(switchOf("Enable Acme board"))?.getAttribute("aria-checked")).toBe("false"), WAIT);
    });

    test.each([
      ["a plugin of yours", "[data-ui-plugin=acme-board]", "Version"],
      ["a shipped plugin", "[data-system-plugin=storage]", "Registries"],
    ])("a click on the row of %s opens its detail; the switch does not", async (_name, selector, label) => {
      const { view } = world();
      const row = (await found(view, selector)).closest<HTMLElement>("[data-slot=extension-row]")!;
      fireEvent.click(row.querySelector("[role=switch]")!);
      expect(document.body.querySelector("[data-slot=detail-dialog]")).toBeNull();
      fireEvent.click(row);
      const dialog = await waitFor(() => {
        const found = document.body.querySelector<HTMLElement>("[data-slot=detail-dialog]");
        expect(found).not.toBeNull();
        return found!;
      }, WAIT);
      expect(within(dialog).getByText(label)).toBeTruthy();
    });

    test("Remove asks first, deletes the plugin, and Undo brings it back", async () => {
      const { demo, view } = world();
      await rowOf(view, "acme-board");
      fireEvent.click(await found(view, '[aria-label="Remove Acme board"]'));
      const ask = await found(view, '[role=group][aria-label="Remove Acme board?"]');
      expect(demo.calls.some((call) => call.method === "ui.plugins.remove")).toBe(false);
      fireEvent.click(within(ask).getByText("Confirm remove"));
      // a boolean, not the element: a failed `expect(element)` would pretty-print the whole page on every poll
      await waitFor(() => expect(view.container.querySelector("[data-ui-plugin=acme-board]") === null).toBe(true), WAIT);
      fireEvent.click(await view.findByText("Undo"));
      await rowOf(view, "acme-board");
      expect(demo.calls.find((call) => call.method === "ui.plugins.restore")?.params).toEqual({ id: "acme-board", version: 1 });
    });

    test("with no plugin of yours, the section says how to ask the agent for one", async () => {
      const { view } = world([], []);
      expect(await view.findByText("No plugins of your own yet", {}, WAIT)).toBeTruthy();
      expect(view.getByText(/Make me a Pomodoro timer widget/)).toBeTruthy();
    });

    test("turning a shipped plugin off moves it to the changed ones, and Reset to default puts it back", async () => {
      const { demo, view } = world();
      fireEvent.click(await found(view, switchOf("Enable skills")));
      const changed = await found(view, "[data-system-plugin=skills][data-origin=system_modified]");
      expect(changed.closest("section")?.getAttribute("aria-label")).toBe("Changed system plugins");
      expect(within(changed).getByText("Modified")).toBeTruthy();
      expect(demo.calls.find((call) => call.method === "plugins.set_enabled")?.params).toEqual({ id: "skills", enabled: false });
      fireEvent.click(await found(view, '[aria-label="Reset skills to default"]'));
      await waitFor(() => expect(view.container.querySelector("[data-system-plugin=skills]")?.closest("section")?.getAttribute("aria-label")).toBe("Built-in"), WAIT);
      expect(view.container.querySelector(switchOf("Enable skills"))?.getAttribute("aria-checked")).toBe("true");
    });

    test("a plugin that provides a service the host needs cannot be switched off", async () => {
      const { view } = world();
      expect((await found(view, switchOf("Enable storage"))).hasAttribute("data-disabled")).toBe(true);
    });

    test("the preview toggle makes the app ask for the preview entries", async () => {
      const { demo, view } = world();
      fireEvent.click(await view.findByRole("switch", { name: "Preview in this window" }));
      await waitFor(() => expect(demo.calls.some((call) => call.method === "ui.contributions.list" && call.params["include_preview"] === true)).toBe(true), WAIT);
    });
  });
}
