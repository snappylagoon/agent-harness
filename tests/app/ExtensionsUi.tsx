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

  describe("the plugin settings pages", () => {
    test("Core plugins is a settings page, with plugins grouped by category", async () => {
      const { view } = world();
      const models = await found(view, "section[aria-label=Models]");
      expect(models.querySelector("[data-core-plugin=bedrock]")).not.toBeNull();
      expect(view.container.querySelector("section[aria-label=Data] [data-core-plugin=storage]")).not.toBeNull();
      expect(view.container.querySelector("section[aria-label=Integrations] [data-core-plugin=own]")).not.toBeNull();
      expect(view.container.querySelector("[data-community-plugin]")).toBeNull();
    });

    test("an experimental plugin has a badge, a failed one is marked", async () => {
      const { view } = world();
      expect(within(await found(view, "[data-core-plugin=own]")).getByText("Experimental")).toBeTruthy();
      expect(within(await found(view, "[data-core-plugin=ollama]")).getByText("failed")).toBeTruthy();
    });

    test("the search box of the Core plugins cuts the rows", async () => {
      const { view } = world();
      await found(view, "[data-core-plugin=bedrock]");
      fireEvent.change(view.getByRole("searchbox", { name: "Search core plugins" }), { target: { value: "bedrock" } });
      await waitFor(() => expect(view.container.querySelector("[data-core-plugin=skills]") === null).toBe(true), WAIT);
      expect(view.container.querySelector("[data-core-plugin=bedrock]")).not.toBeNull();
    });

    test("turning a core plugin off shows Changed from default, and Reset puts it back", async () => {
      const { demo, view } = world();
      fireEvent.click(await found(view, switchOf("Enable Skills")));
      const changed = await found(view, "[data-core-plugin=skills][data-changed=true]");
      expect(within(changed).getByText("Changed from default")).toBeTruthy();
      expect(demo.calls.find((call) => call.method === "plugins.set_enabled")?.params).toEqual({ id: "skills", enabled: false });
      fireEvent.click(await found(view, '[aria-label="Reset Skills to default"]'));
      await waitFor(() => expect(view.container.querySelector("[data-core-plugin=skills][data-changed=true]") === null).toBe(true), WAIT);
      expect(demo.calls.some((call) => call.method === "plugins.reset")).toBe(true);
      expect(view.container.querySelector(switchOf("Enable Skills"))?.getAttribute("aria-checked")).toBe("true");
    });

    test("a plugin that provides a service the host needs shows a lock, not a switch", async () => {
      const { view } = world();
      await found(view, "[data-core-plugin=storage]");
      expect(view.container.querySelector(switchOf("Enable Storage"))).toBeNull();
      expect(view.container.querySelector('[role=img][aria-label="Storage cannot be turned off"]')).not.toBeNull();
    });

    test("a click on a core row opens its detail; the switch does not", async () => {
      const { view } = world();
      const row = (await found(view, "[data-core-plugin=skills]")).closest<HTMLElement>("[data-slot=extension-row]")!;
      fireEvent.click(row.querySelector("[role=switch]")!);
      expect(document.body.querySelector("[data-slot=detail-dialog]")).toBeNull();
      fireEvent.click(row);
      const dialog = await waitFor(() => {
        const open = document.body.querySelector<HTMLElement>("[data-slot=detail-dialog]");
        expect(open).not.toBeNull();
        return open!;
      }, WAIT);
      expect(within(dialog).getByText("Registries")).toBeTruthy();
    });

    test("the preview toggle makes the app ask for the preview entries", async () => {
      const { demo, view } = world();
      fireEvent.click(await view.findByRole("switch", { name: "Preview in this window" }));
      await waitFor(() => expect(demo.calls.some((call) => call.method === "ui.contributions.list" && call.params["include_preview"] === true)).toBe(true), WAIT);
    });

    test("the files the host refused are listed under the sub-tabs", async () => {
      const { view } = world([{ owner: "ui-plugins", path: "acme-board/ui.plugin.json", message: "entry acme-board.panel: bad order", plugin: "acme-board" }]);
      expect(within(await view.findByRole("list", { name: "Refusals" }, WAIT)).getByText(/bad order/)).toBeTruthy();
    });
  });

  describe("the Community plugins settings page", () => {
    const community = async (refusals: Parameters<typeof world>[0] = [], installed?: readonly never[]) => {
      const opened = world(refusals, installed);
      fireEvent.click(await opened.view.findByRole("tab", { name: "Community Plugins" }, WAIT));
      return opened;
    };
    const yours = async (view: ReturnType<typeof render>) => fireEvent.click(await view.findByRole("button", { name: "Yours" }, WAIT));

    test("Installed shows a marketplace plugin with its trust, author, version and what it asks for in plain words", async () => {
      const { view } = await community();
      const row = await found(view, "[data-community-plugin=acme-notes]");
      expect(row.getAttribute("data-trust")).toBe("marketplace");
      expect(within(row).getByText("From a marketplace")).toBeTruthy();
      expect(within(row).getByText("v1.0.0")).toBeTruthy();
      const asks = within(view.getByRole("list", { name: "What Acme notes asks for" }));
      expect(asks.getByText("Add tools the agent can use.")).toBeTruthy();
      expect(asks.getByText("Allowed")).toBeTruthy();
      expect(asks.getByText("Waiting for your approval")).toBeTruthy();
      expect(view.container.querySelector("[data-core-plugin]")).toBeNull();
    });

    test("Approve calls the grant, then the capability can be revoked", async () => {
      const { demo, view } = await community();
      fireEvent.click(await found(view, '[aria-label="Approve hooks_observe"]'));
      await found(view, '[data-capability=hooks_observe][data-state=granted]');
      expect(demo.calls.find((call) => call.method === "plugins.grants.approve")?.params).toEqual({ id: "acme-notes", capability: "hooks_observe" });
      fireEvent.click(await found(view, '[aria-label="Revoke hooks_observe"]'));
      await found(view, '[data-capability=hooks_observe][data-state=revoked]');
      expect(demo.calls.some((call) => call.method === "plugins.grants.revoke")).toBe(true);
    });

    test("Deny calls the grant and the buttons go away", async () => {
      const { demo, view } = await community();
      fireEvent.click(await found(view, '[aria-label="Deny hooks_observe"]'));
      await found(view, '[data-capability=hooks_observe][data-state=denied]');
      expect(demo.calls.some((call) => call.method === "plugins.grants.deny")).toBe(true);
      expect(view.container.querySelector('[aria-label="Approve hooks_observe"]')).toBeNull();
    });

    test("the switch of an installed plugin turns it off through plugins.set_enabled", async () => {
      const { demo, view } = await community();
      fireEvent.click(await found(view, switchOf("Enable Acme notes")));
      await waitFor(() => expect(view.container.querySelector("[data-community-plugin=acme-notes]")?.getAttribute("data-status")).toBe("disabled"), WAIT);
      expect(demo.calls.find((call) => call.method === "plugins.set_enabled")?.params).toEqual({ id: "acme-notes", enabled: false });
    });

    test("Yours lists the plugins of the person, with status and last error", async () => {
      const { view } = await community();
      await yours(view);
      const active = await rowOf(view, "acme-board");
      expect(active.getAttribute("data-status")).toBe("active");
      expect(view.getByText(/Last error: entry old-notes\.note/)).toBeTruthy();
      expect(view.container.querySelector("[data-community-plugin=acme-notes]")).toBeNull();
    });

    test("the switch of a plugin of yours turns it off through the host, and the row stays", async () => {
      const { demo, view } = await community();
      await yours(view);
      await rowOf(view, "acme-board");
      const toggle = await found(view, switchOf("Enable Acme board"));
      expect(toggle.getAttribute("aria-checked")).toBe("true");
      fireEvent.click(toggle);
      await waitFor(() => expect(view.container.querySelector("[data-ui-plugin=acme-board]")?.getAttribute("data-status")).toBe("disabled"), WAIT);
      expect(demo.calls.find((call) => call.method === "ui.plugins.set_status")?.params).toEqual({ id: "acme-board", status: "disabled" });
      await waitFor(() => expect(view.container.querySelector(switchOf("Enable Acme board"))?.getAttribute("aria-checked")).toBe("false"), WAIT);
    });

    test("a click on a community row opens its detail with what it asks for; the switch does not", async () => {
      const { view } = await community();
      const row = (await found(view, "[data-community-plugin=acme-notes]")).closest<HTMLElement>("[data-slot=extension-row]")!;
      fireEvent.click(row.querySelector("[role=switch]")!);
      expect(document.body.querySelector("[data-slot=detail-dialog]")).toBeNull();
      fireEvent.click(row);
      const dialog = await waitFor(() => {
        const open = document.body.querySelector<HTMLElement>("[data-slot=detail-dialog]");
        expect(open).not.toBeNull();
        return open!;
      }, WAIT);
      expect(within(dialog).getByText("Trust")).toBeTruthy();
      expect(within(dialog).getByText("What it asks for")).toBeTruthy();
    });

    test("Remove asks first, deletes the plugin, and Undo brings it back", async () => {
      const { demo, view } = await community();
      await yours(view);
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

    test("Restore of a plugin of yours opens its history", async () => {
      const { view } = await community();
      await yours(view);
      await rowOf(view, "acme-board");
      const row = view.container.querySelector<HTMLElement>("[data-ui-plugin=acme-board]")!.closest<HTMLElement>("[data-slot=extension-row]")!;
      fireEvent.click(within(row).getByRole("button", { name: "Restore" }));
      expect(await view.findByRole("dialog", { name: "History of acme-board" }, WAIT)).toBeTruthy();
    });

    const browse = async (view: ReturnType<typeof render>) => fireEvent.click(await view.findByRole("button", { name: "Browse" }, WAIT));
    const turnOn = async (view: ReturnType<typeof render>) => fireEvent.click(await within(await view.findByRole("region", { name: "Turn on community plugins" }, WAIT)).findByRole("button", { name: "Turn on community plugins" }));
    const dialogOf = async () => within(await waitFor(() => {
      const open = document.body.querySelector<HTMLElement>("[role=dialog]");
      expect(open).not.toBeNull();
      return open!;
    }, WAIT));

    test("the gate screen shows while the gate is restricted, and Turn on opens Browse", async () => {
      const { demo, view } = await community();
      await turnOn(view);
      expect((await found(view, "[data-catalogue-card=acme-weather]")).getAttribute("data-state")).toBe("available");
      expect(demo.calls.find((call) => call.method === "plugins.community_gate.set")?.params).toEqual({ gate: "allowed" });
      await waitFor(() => expect(view.container.querySelector("[data-community-gate=allowed]")).not.toBeNull(), WAIT);
    });

    test("while the gate is restricted, Browse shows the cards and the Install button is off with the reason", async () => {
      const { view } = await community();
      await browse(view);
      const install = await found(view, "[data-catalogue-card=acme-weather] button[aria-label=\"Install Acme weather\"]");
      expect((install as HTMLButtonElement).disabled).toBe(true);
      expect(install.getAttribute("title")).toBe("Turn on community plugins first.");
      expect(view.container.querySelector("[data-catalogue-card=acme-timer] button[aria-label=\"Remove Acme timer\"]")).not.toBeNull();
    });

    test("Install shows what the plugin asks for, and installs only after Approve, with the hash", async () => {
      const { demo, view } = await community();
      await turnOn(view);
      fireEvent.click(await found(view, "[data-catalogue-card=acme-weather] button[aria-label=\"Install Acme weather\"]"));
      const dialog = await dialogOf();
      expect(await dialog.findByText("Connect to api.weather.example.", {}, WAIT)).toBeTruthy();
      expect(dialog.getByText("Add screens and panels to this app.")).toBeTruthy();
      expect(dialog.getAllByText(/stays refused until the app runs community code in a separate worker/)).toHaveLength(1);
      expect(demo.calls.some((call) => call.method === "marketplace.community.install")).toBe(false);
      fireEvent.click(dialog.getByRole("button", { name: "Approve and install" }));
      await waitFor(() => expect(demo.calls.find((call) => call.method === "marketplace.community.install")?.params).toEqual({ id: "acme-weather", version: "1.2.0", sha256: "a1".repeat(32), trusted: true }), WAIT);
      expect(await dialog.findByText(/^Installed Acme weather/, {}, WAIT)).toBeTruthy();
      fireEvent.click(dialog.getAllByRole("button", { name: "Close" })[0]!);
      await waitFor(() => expect(view.container.querySelector("[data-catalogue-card=acme-weather]")?.getAttribute("data-state")).toBe("installed_disabled"), WAIT);
    });

    test("Enable on an installed card calls marketplace.set_enabled with the community ref", async () => {
      const { demo, view } = await community();
      await turnOn(view);
      fireEvent.click(await found(view, "[data-catalogue-card=acme-timer] button[aria-label=\"Enable Acme timer\"]"));
      await waitFor(() => expect(view.container.querySelector("[data-catalogue-card=acme-timer]")?.getAttribute("data-state")).toBe("enabled"), WAIT);
      expect(demo.calls.find((call) => call.method === "marketplace.set_enabled")?.params).toEqual({ ref: "acme-timer@community", enabled: true });
    });

    test("Remove on a card uninstalls it, and Undo installs the same version again with trust", async () => {
      const { demo, view } = await community();
      await turnOn(view);
      fireEvent.click(await found(view, "[data-catalogue-card=acme-timer] button[aria-label=\"Remove Acme timer\"]"));
      await waitFor(() => expect(view.container.querySelector("[data-catalogue-card=acme-timer]")?.getAttribute("data-state")).toBe("available"), WAIT);
      expect(demo.calls.find((call) => call.method === "marketplace.community.uninstall")?.params).toEqual({ id: "acme-timer" });
      fireEvent.click(await view.findByText("Undo"));
      await waitFor(() => expect(demo.calls.find((call) => call.method === "marketplace.community.install")?.params).toEqual({ id: "acme-timer", version: "0.3.0", trusted: true }), WAIT);
    });

    test("Add from GitHub URL is off while restricted", async () => {
      const { view } = await community();
      await browse(view);
      expect(((await view.findByRole("button", { name: "Add from GitHub URL" }, WAIT)) as HTMLButtonElement).disabled).toBe(true);
    });

    test("Add from GitHub URL shows the second warning and asks nothing until the person confirms", async () => {
      const { demo, view } = await community();
      await turnOn(view);
      fireEvent.click(await view.findByRole("button", { name: "Add from GitHub URL" }, WAIT));
      const first = await dialogOf();
      fireEvent.change(first.getByLabelText("GitHub URL"), { target: { value: "https://github.com/acme/clock" } });
      fireEvent.click(first.getByRole("button", { name: "Continue" }));
      const warning = await dialogOf();
      expect(await warning.findByText("This plugin was not reviewed. Nobody checked it.", {}, WAIT)).toBeTruthy();
      expect(demo.calls.some((call) => call.method === "marketplace.community.add_url")).toBe(false);
      fireEvent.click(warning.getByRole("button", { name: /I understand/ }));
      expect(await warning.findByRole("button", { name: "Approve and install" }, WAIT)).toBeTruthy();
      expect(demo.calls.filter((call) => call.method === "marketplace.community.add_url").map((call) => call.params)).toEqual([{ url: "https://github.com/acme/clock", trusted: false }]);
    });

    test("with no plugin of yours, the view says how to ask the agent for one", async () => {
      const { view } = await community([], []);
      await yours(view);
      expect(await view.findByText("No plugins of your own yet", {}, WAIT)).toBeTruthy();
      expect(view.getByText(/Make me a Pomodoro timer widget/)).toBeTruthy();
    });
  });
}
