import { afterEach, describe, expect, test } from "bun:test";

import { App } from "@agent-harness/app/App";
import type { Connection } from "@agent-harness/app/connection/Connect";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";

import { cleanup, fireEvent, render, waitFor, waitUntilGone, within } from "./Dom";

// The MCP servers tab of the settings screen in the DOM, on the demo world: <search> <list or grid> <add server>, then the servers. Registered by `Ui.test.tsx`.

type Spied = Connection & { connects: Record<string, unknown>[] };

const connect = (options: { operator?: boolean } = {}): Spied => {
  const demo = createDemoBackend({ validate: true, ...options });
  const connects: Record<string, unknown>[] = [];
  const original = demo.client.mcp.servers.connect.bind(demo.client.mcp.servers);
  demo.client.mcp.servers.connect = ((params: Record<string, unknown>) => {
    connects.push(params);
    return original(params as never);
  }) as never;
  return { mode: "demo", client: demo.client, label: "Demo data (in memory)", dispose: () => demo.client.close(), connects };
};

async function openMcp(connection: Connection) {
  window.location.hash = "#/settings";
  const view = render(<App connection={connection} />);
  fireEvent.click(await waitFor(() => view.getByRole("tab", { name: "MCP servers" })));
  const region = await waitFor(() => view.getByRole("region", { name: "MCP servers" }));
  await waitFor(() => within(region).getByText("docs"));
  return {
    view,
    region,
    toolbar: () => within(region).getByRole("toolbar", { name: "Tools for the servers" }),
    row: (id: string): HTMLElement | null => region.querySelector(`[data-server="${id}"]`),
    /** The "Add server" button, and the form it opens. */
    openForm: async (): Promise<HTMLElement> => {
      fireEvent.click(within(region).getByRole("button", { name: "Add server" }));
      return await waitFor(() => view.getByRole("region", { name: "Connect a server" }));
    },
  };
}

const fill = (form: HTMLElement, name: string, address: string, token = ""): void => {
  fireEvent.change(within(form).getByLabelText("Name"), { target: { value: name } });
  fireEvent.change(within(form).getByLabelText("Address"), { target: { value: address } });
  fireEvent.change(within(form).getByLabelText(/^Token/), { target: { value: token } });
};

const submit = (form: HTMLElement): void => void fireEvent.click(within(form).getByRole("button", { name: "Connect server" }));

export function mcpSettingsTests(): void {
  describe("the MCP servers tab", () => {
    afterEach(() => {
      cleanup();
      window.localStorage.clear();
    });

    test("the toolbar has a search box, a choice of list or grid, and the button that adds a server, in that order", async () => {
      const ui = await openMcp(connect());
      const toolbar = ui.toolbar();
      const controls = [...toolbar.querySelectorAll("input, button")].map((one) => one.getAttribute("aria-label") ?? one.textContent);
      expect(controls).toEqual(["Search servers", "List view", "Grid view", "Refresh servers", "Add server"]);
      expect(within(toolbar).getByRole("button", { name: "List view" }).getAttribute("aria-pressed")).toBe("true");
    });

    test("Refresh reads the servers from the engine again", async () => {
      const connection = connect();
      const list = connection.client.mcp.servers.list.bind(connection.client.mcp.servers);
      let reads = 0;
      connection.client.mcp.servers.list = ((params: never) => {
        reads += 1;
        return list(params);
      }) as never;
      const ui = await openMcp(connection);
      const before = reads;
      fireEvent.click(within(ui.toolbar()).getByRole("button", { name: "Refresh servers" }));
      await waitFor(() => expect(reads).toBe(before + 1));
    });

    test("the head is the search, then view, refresh and Add server at the right; there is no intro text", async () => {
      const ui = await openMcp(connect());
      const toolbar = ui.toolbar();
      expect(within(toolbar).queryByRole("heading")).toBeNull(); // the page's own header names the option
      expect([...toolbar.querySelectorAll("input, button")].map((one) => one.getAttribute("aria-label") ?? one.textContent)).toEqual(["Search servers", "List view", "Grid view", "Refresh servers", "Add server"]);
      expect(within(ui.region).queryByText(/Servers whose tools the agent can use/)).toBeNull();
    });

    test("lists each server in a table with its state, where it points, and its tools; a failed one says why", async () => {
      const ui = await openMcp(connect());
      expect(within(ui.region).getByRole("table", { name: "MCP servers list" })).toBeTruthy();
      const docs = ui.row("docs")!;
      expect(docs.getAttribute("data-status")).toBe("connected");
      expect(within(docs).getByText("Connected")).toBeTruthy();
      expect(within(docs).getByText("https://mcp.docs.example.com/mcp")).toBeTruthy();
      expect(within(docs).getByText("Plugins file")).toBeTruthy();
      expect(within(docs).getByText(/2 tools \(2 read-only\)/)).toBeTruthy();
      expect(within(docs).getByLabelText("Tools of docs").textContent).toContain("docs___search");
      const files = ui.row("files")!;
      expect(files.getAttribute("data-status")).toBe("failed");
      expect(within(files).getByRole("alert").textContent).toContain("spawn npx ENOENT");
      expect(within(files).getByText("stdio")).toBeTruthy();
    });

    test("the search narrows the servers by name, address or tool, and says so when nothing matches", async () => {
      const ui = await openMcp(connect());
      const search = within(ui.toolbar()).getByLabelText("Search servers");
      fireEvent.change(search, { target: { value: "filesystem" } });
      await waitUntilGone(() => ui.row("docs"));
      expect(ui.row("files")).toBeTruthy();
      fireEvent.change(search, { target: { value: "docs___search" } });
      await waitFor(() => expect(ui.row("docs")).toBeTruthy());
      expect(ui.row("files")).toBeNull();
      fireEvent.change(search, { target: { value: "nothing like this" } });
      await waitFor(() => within(ui.region).getByText(/No server matches/));
      fireEvent.change(search, { target: { value: "" } });
      await waitFor(() => expect(ui.row("files")).toBeTruthy());
    });

    test("the grid shows the same servers as cards, with the same buttons, and is remembered", async () => {
      const connection = connect();
      const ui = await openMcp(connection);
      fireEvent.click(within(ui.toolbar()).getByRole("button", { name: "Grid view" }));
      await waitFor(() => within(ui.region).getByRole("list", { name: "MCP servers grid" }));
      expect(within(ui.region).queryByRole("table")).toBeNull();
      expect(within(ui.row("docs")!).getByRole("button", { name: "Disconnect docs" })).toBeTruthy();
      expect(within(ui.row("files")!).getByRole("alert").textContent).toContain("ENOENT");
      cleanup();
      const again = await openMcp(connection);
      expect(within(again.region).getByRole("list", { name: "MCP servers grid" })).toBeTruthy();
    });

    test("a server is disconnected and connected again from its row; one of the plugins file has no Remove", async () => {
      const ui = await openMcp(connect());
      fireEvent.click(within(ui.row("docs")!).getByRole("button", { name: "Disconnect docs" }));
      await waitFor(() => expect(ui.row("docs")!.getAttribute("data-status")).toBe("disabled"));
      expect(within(ui.row("docs")!).getByText("Disconnected")).toBeTruthy();
      expect(within(ui.row("docs")!).queryByLabelText("Tools of docs")).toBeNull();
      fireEvent.click(within(ui.row("docs")!).getByRole("button", { name: "Connect docs" }));
      await waitFor(() => expect(ui.row("docs")!.getAttribute("data-status")).toBe("connected"));
      expect(within(ui.row("docs")!).queryByRole("button", { name: "Remove docs" })).toBeNull();
    });

    test("Add server opens a modal: it is titled, takes the focus, makes the page behind inert, and Escape closes it", async () => {
      const ui = await openMcp(connect());
      expect(ui.view.queryByRole("dialog")).toBeNull();
      const form = await ui.openForm();
      const dialog = await waitFor(() => ui.view.getByRole("dialog", { name: "Add an MCP server" }));
      expect(dialog.contains(form)).toBe(true);
      expect(dialog.contains(document.activeElement)).toBe(true);
      // behind a modal the page is out of reach: its toolbar and table are not in the accessibility tree
      expect(ui.view.queryByRole("toolbar", { name: "Tools for the servers" })).toBeNull();
      fireEvent.keyDown(document.activeElement ?? dialog, { key: "Escape" });
      await waitUntilGone(() => ui.view.queryByRole("dialog"));
      expect(ui.toolbar()).toBeTruthy();
    });

    test("the form is behind the Add server button, says what is wrong and sends nothing until it is right", async () => {
      const connection = connect();
      const ui = await openMcp(connection);
      expect(ui.view.queryByRole("region", { name: "Connect a server" })).toBeNull();
      const form = await ui.openForm();
      fill(form, "My_Docs", "not an address", "a b");
      submit(form);
      const problems = await waitFor(() => within(form).getByRole("alert"));
      expect(problems.querySelectorAll("li")).toHaveLength(3);
      expect(connection.connects).toEqual([]);
    });

    test("a new server is connected with its token named, the form closes, it is listed as added here, and removed after a confirmation", async () => {
      const connection = connect();
      const ui = await openMcp(connection);
      const form = await ui.openForm();
      fill(form, "issues", "https://mcp.example.com/mcp", "GITHUB_TOKEN");
      submit(form);
      await waitFor(() => expect(ui.row("issues")).toBeTruthy());
      await waitUntilGone(() => document.body.querySelector("[data-slot='dialog-content']"));
      expect(connection.connects).toEqual([{ serverId: "issues", url: "https://mcp.example.com/mcp", headers: { Authorization: "Bearer secret:env:GITHUB_TOKEN" }, trustAnnotations: false }]);
      expect(within(ui.row("issues")!).getByText("Added here")).toBeTruthy();
      expect(within(ui.row("issues")!).getByText("Connected")).toBeTruthy();
      expect(document.body.textContent).not.toContain("secret:env");
      // the form is empty when it is opened again
      expect((within(await ui.openForm()).getByLabelText("Name") as HTMLInputElement).value).toBe("");
      fireEvent.click(within(document.body.querySelector("[data-slot='dialog-content']") as HTMLElement).getByRole("button", { name: "Close" }));
      await waitUntilGone(() => document.body.querySelector("[data-slot='dialog-content']"));

      fireEvent.click(within(ui.row("issues")!).getByRole("button", { name: "Remove issues" }));
      const dialog = await waitFor(() => within(document.body).getByRole("alertdialog"));
      expect(within(dialog).getByText("Remove issues?")).toBeTruthy();
      fireEvent.click(within(dialog).getByRole("button", { name: "Keep it" }));
      await waitUntilGone(() => within(document.body).queryByRole("alertdialog"));
      expect(ui.row("issues")).toBeTruthy();

      fireEvent.click(within(ui.row("issues")!).getByRole("button", { name: "Remove issues" }));
      fireEvent.click(within(await waitFor(() => within(document.body).getByRole("alertdialog"))).getByRole("button", { name: "Remove" }));
      await waitFor(() => expect(ui.row("issues")).toBeNull());
    });

    test("what the engine refuses is shown as it says it, and a server that did not answer is listed as failed", async () => {
      const ui = await openMcp(connect());
      const form = await ui.openForm();
      fill(form, "plain", "http://mcp.example.com/mcp");
      submit(form);
      await waitFor(() => within(form).getByText(/plain http to another machine/));
      expect(ui.row("plain")).toBeNull();

      fill(form, "down", "https://down.example.com/mcp");
      submit(form);
      await waitFor(() => expect(ui.row("down")?.getAttribute("data-status")).toBe("failed"));
      expect(ui.row("down")!.textContent).toContain("connection refused");
      // the form stays open with the reason, so the person can correct the address
      expect(within(form).getByText(/connection refused/)).toBeTruthy();
    });

    test("a token that may not read the configuration does not get the tab", async () => {
      window.location.hash = "#/settings";
      const view = render(<App connection={connect({ operator: false })} />);
      await waitFor(() => view.getByRole("tab", { name: "Experimental" }));
      expect(view.queryByRole("tab", { name: "MCP servers" })).toBeNull();
    });
  });
}
