import { afterEach, describe, expect, test } from "bun:test";
import axe from "axe-core";

import { App } from "@agent-harness/app/App";
import type { Connection } from "@agent-harness/app/connection/Connect";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { AgentError } from "@agent-harness/client-sdk";

import { cleanup, fireEvent, render, waitFor, waitUntilGone, within } from "./Dom";

// The Projects page (`#/projects`) in the DOM on the demo world: the table and the grid, the search and the filters, the sort, Open, Settings and Remove, and the
// empty, error and not-set-up states. The pure parts are ProjectsView.test.ts. Registered by `Ui.test.tsx`.

const SHOP = String.raw`C:\Work\shop-git`;

type Fail = "none" | "list" | "unavailable";

function connect(fail: Fail = "none") {
  const demo = createDemoBackend({ validate: true });
  const projects = fail === "none" ? demo.client.projects : { ...demo.client.projects, list: async () => Promise.reject(new AgentError({ code: fail === "unavailable" ? "projects_not_configured" : "internal", message: "no store", status: fail === "unavailable" ? 501 : 500 })) };
  const client = fail === "none" ? demo.client : new Proxy(demo.client, { get: (target, key) => (key === "projects" ? projects : Reflect.get(target, key)) });
  const connection: Connection = { mode: "demo", client, label: "Demo data (in memory)", dispose: () => demo.client.close() };
  return { demo, connection };
}

/** Two projects: Shop with a folder and two chats (one closed), and Notes with none. */
async function seeded(fail: Fail = "none") {
  const world = connect(fail);
  const client = world.demo.client;
  const shop = await client.projects.create({ name: "Shop", repos: [SHOP] });
  const notes = await client.projects.create({ name: "Notes" });
  const first = await client.sessions.create({ title: "Cart", project: shop.id });
  await client.sessions.create({ title: "Checkout", project: shop.id });
  await client.sessions.update({ sessionId: first.session.id, state: "closed" });
  return { ...world, shop, notes };
}

async function openPage(connection: Connection) {
  window.location.hash = "#/projects";
  const view = render(<App connection={connection} />);
  const region = await waitFor(() => view.getByRole("region", { name: "Projects" }), { timeout: 3000 });
  return {
    view,
    region,
    row: (name: string): HTMLElement | null => region.querySelector(`[data-project="${name}"]`),
    names: (): string[] => [...region.querySelectorAll("[data-project]")].map((row) => row.getAttribute("data-project") ?? ""),
    dialog: (): HTMLElement => within(document.body).getByRole("dialog"),
  };
}

async function listed(fail: Fail = "none") {
  const world = await seeded(fail);
  const ui = await openPage(world.connection);
  if (fail === "none") {
    await waitFor(() => { if (ui.row("Shop") === null) throw new Error("no row"); }, { timeout: 3000 });
  }
  return { ...world, ...ui };
}

export function projectsPageTests(): void {
  describe("the Projects page", () => {
    afterEach(() => {
      cleanup();
      window.localStorage.clear();
    });

    test("each project shows its kind, folders, sessions and last activity, with Open, Settings and Remove", async () => {
      const ui = await listed();
      await waitFor(() => expect(within(ui.row("Shop")!).getByText("(1 open)")).toBeTruthy());
      const shop = ui.row("Shop")!;
      expect(within(shop).getByText("Coding")).toBeTruthy();
      expect(shop.querySelector("[data-cell=folders]")?.textContent).toContain("shop-git");
      expect(shop.querySelector("[data-cell=sessions]")?.textContent).toContain("2");
      expect(shop.querySelector("time")).toBeTruthy();
      expect(within(ui.row("Notes")!).getByText("No chat yet")).toBeTruthy();
      for (const action of ["Open Shop", "Settings of Shop", "Remove Shop"]) {
        expect(within(shop).getByRole("button", { name: action })).toBeTruthy();
      }
    });

    test("the page is titled with a muted description, the toolbar and the filters", async () => {
      const ui = await listed();
      expect(ui.view.getByRole("heading", { name: "Projects" })).toBeTruthy();
      expect(within(ui.region).getByRole("searchbox", { name: "Search projects" })).toBeTruthy();
      for (const name of ["List view", "Grid view", "Refresh projects", "New project", "Add existing folder"]) {
        expect(within(ui.region).getByRole("button", { name })).toBeTruthy();
      }
      for (const name of ["All", "Recent", "With open sessions", "Coding", "Folder"]) {
        expect(within(ui.region).getByRole("button", { name })).toBeTruthy();
      }
    });

    test.each([
      ["Coding", ["Shop"]],
      ["Folder", ["Notes"]],
      ["With open sessions", ["Shop"]],
      ["Recent", ["Shop"]],
      ["All", ["Shop", "Notes"]],
    ])("the %s filter shows %j", async (filter, expected) => {
      const ui = await listed();
      await waitFor(() => expect(within(ui.row("Shop")!).getByText("(1 open)")).toBeTruthy());
      fireEvent.click(within(ui.region).getByRole("button", { name: filter }));
      await waitFor(() => expect(ui.names()).toEqual(expected));
    });

    test("a search matches a linked folder's path, and a search with no match says so", async () => {
      const ui = await listed();
      await waitFor(() => expect(within(ui.row("Shop")!).getByText("(1 open)")).toBeTruthy());
      const box = within(ui.region).getByRole("searchbox", { name: "Search projects" });
      fireEvent.change(box, { target: { value: "shop-git" } });
      await waitFor(() => expect(ui.names()).toEqual(["Shop"]));
      fireEvent.change(box, { target: { value: "zzz" } });
      await waitFor(() => expect(within(ui.region).getByText(/No project matches/)).toBeTruthy());
    });

    test("a column header sorts, and says which way in aria-sort", async () => {
      const ui = await listed();
      const header = (): HTMLElement => within(ui.region).getByRole("columnheader", { name: /^Project/ });
      expect(header().getAttribute("aria-sort")).toBe("none");
      fireEvent.click(within(header()).getByRole("button"));
      await waitFor(() => expect(header().getAttribute("aria-sort")).toBe("ascending"));
      expect(ui.names()).toEqual(["Notes", "Shop"]);
      fireEvent.click(within(header()).getByRole("button"));
      await waitFor(() => expect(ui.names()).toEqual(["Shop", "Notes"]));
    });

    test("the grid shows the same projects and the choice is remembered", async () => {
      const ui = await listed();
      fireEvent.click(within(ui.region).getByRole("button", { name: "Grid view" }));
      await waitFor(() => expect(within(ui.region).getByRole("list", { name: "Projects grid" })).toBeTruthy());
      expect(ui.names()).toEqual(["Shop", "Notes"]);
      expect(window.localStorage.getItem("agent-harness-app.collection.projects")).toBe("grid");
      cleanup();
      const again = await openPage((await seeded()).connection);
      expect(within(again.region).getByRole("list", { name: "Projects grid" })).toBeTruthy();
    });

    test("Open goes into the project", async () => {
      const ui = await listed();
      fireEvent.click(within(ui.row("Shop")!).getByRole("button", { name: "Open Shop" }));
      await waitFor(() => expect(window.location.hash.startsWith(`#/projects/${ui.shop.id}`)).toBe(true));
    });

    test("Settings opens the project's settings dialog", async () => {
      const ui = await listed();
      fireEvent.click(within(ui.row("Shop")!).getByRole("button", { name: "Settings of Shop" }));
      await waitFor(() => expect(within(ui.dialog()).getByText("General")).toBeTruthy());
    });

    test.each(["List view", "Grid view"])("%s: a click on a plain part of a project opens its settings, the buttons do not; the header is locked", async (view) => {
      const ui = await listed();
      fireEvent.click(within(ui.region).getByRole("button", { name: view }));
      await waitFor(() => { if (ui.row("Shop")?.querySelector("[data-cell=sessions], dl") === null) throw new Error("not drawn"); });
      expect(ui.region.querySelector("[data-slot=scroll-pages]")!.className).toContain("[&_[data-slot=table-header]_th]:sticky");
      const shop = ui.row("Shop")!;
      fireEvent.click(within(shop).getByRole("button", { name: "Remove Shop" }));
      await waitFor(() => within(document.body).getByRole("alertdialog"));
      expect(within(document.body).queryByText("General")).toBeNull();
      fireEvent.click(within(within(document.body).getByRole("alertdialog")).getByRole("button", { name: "Keep it" }));
      await waitUntilGone(() => document.body.querySelector("[role=alertdialog]"));
      fireEvent.click(shop.querySelector("[data-cell=sessions], dl")!);
      await waitFor(() => expect(within(ui.dialog()).getByText("General")).toBeTruthy());
    });

    test.each(["List view", "Grid view"])("%s: the name link goes into the project and opens no settings", async (view) => {
      const ui = await listed();
      fireEvent.click(within(ui.region).getByRole("button", { name: view }));
      await waitFor(() => within(ui.region).getByRole("link", { name: "Shop" }));
      fireEvent.click(within(ui.region).getByRole("link", { name: "Shop" }));
      await waitFor(() => expect(window.location.hash.startsWith(`#/projects/${ui.shop.id}`)).toBe(true));
      expect(within(document.body).queryByText("General")).toBeNull();
    });

    test("Remove asks first: keeping it removes nothing, confirming removes the project", async () => {
      const ui = await listed();
      fireEvent.click(within(ui.row("Notes")!).getByRole("button", { name: "Remove Notes" }));
      const ask = await waitFor(() => within(document.body).getByRole("alertdialog"));
      fireEvent.click(within(ask).getByRole("button", { name: "Keep it" }));
      await waitUntilGone(() => document.body.querySelector("[role=alertdialog]"));
      expect(ui.row("Notes") !== null).toBe(true);
      fireEvent.click(within(ui.row("Notes")!).getByRole("button", { name: "Remove Notes" }));
      fireEvent.click(within(await waitFor(() => within(document.body).getByRole("alertdialog"))).getByRole("button", { name: "Remove" }));
      await waitUntilGone(() => ui.row("Notes"));
      expect((await ui.demo.client.projects.list({})).items.map((one) => one.name)).toEqual(["Shop"]);
    });

    test("Add existing folder makes a project of the folder", async () => {
      const ui = await listed();
      fireEvent.click(within(ui.region).getByRole("button", { name: "Add existing folder" }));
      fireEvent.change(within(ui.dialog()).getByLabelText("Project folder"), { target: { value: String.raw`C:\Work\docs` } });
      fireEvent.click(within(ui.dialog()).getByRole("button", { name: "Add as a project" }));
      await waitFor(() => { if (ui.row("docs") === null) throw new Error("no row"); });
    });

    test("with no project there is an empty state that names the way on", async () => {
      const world = connect();
      const ui = await openPage(world.connection);
      await waitFor(() => expect(within(ui.region).getByText(/No project yet/)).toBeTruthy());
    });

    test.each<[Fail, RegExp]>([
      ["list", /no store/],
      ["unavailable", /keeps no projects/],
    ])("a list that cannot be read (%s) says why, and not that there is no project", async (fail, text) => {
      const ui = await listed(fail);
      // the sidebar reads the same list with the default retries: the error shows after them
      await waitFor(() => expect(within(ui.region).getByText(text)).toBeTruthy(), { timeout: 12_000 });
      expect(within(ui.region).queryByText(/No project yet/)).toBeNull();
    });
  });
}

export function projectsPageAxeTests(): void {
  describe("accessibility of the Projects page (axe-core)", () => {
    afterEach(() => {
      cleanup();
      window.localStorage.clear();
    });

    test.each([["list"], ["grid"]])("the %s view has no violation", async (view) => {
      window.localStorage.setItem("agent-harness-app.collection.projects", view);
      const ui = await listed();
      await waitFor(() => expect(within(ui.row("Shop")!).getByText("(1 open)")).toBeTruthy());
      const results = await axe.run(document.body, { runOnly: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"], rules: { "color-contrast": { enabled: false } } });
      expect(results.violations.map((violation) => `${violation.id}: ${violation.nodes.map((node) => node.target.join(" ")).join(" | ")}`)).toEqual([]);
    });
  });
}
