import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { cleanup, fireEvent, releaseDom, render, waitFor, within } from "./Dom";

import { App } from "@agent-harness/app/App";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { closeInspect } from "@agent-harness/app/features/inspect/Inspect";

// Skills, Tools and MCP servers (docs/APP.md, "Settings collections"): a click on a plain cell of a row or card opens the inspect dialog of the item, a click on an action of it does not,
// and the table sits in ScrollPages (locked header). happy-dom has no layout: the classes and data hooks are asserted, not the pixels.

releaseDom();
beforeEach(() => {
  window.location.hash = "";
});
afterEach(() => {
  closeInspect();
  cleanup();
});

const inspectDialog = (): HTMLElement | null => document.body.querySelector<HTMLElement>("[data-inspect]");

type Page = {
  readonly tab: string;
  readonly region: string;
  /** The kind the inspect dialog is opened for. */
  readonly kind: string;
  readonly item: string;
  readonly table: string;
  /** An action of the row or card that must not open the dialog. */
  readonly inner?: (row: HTMLElement) => HTMLElement;
};

const PAGES: readonly Page[] = [
  { tab: "skills", region: "Skills in use", kind: "skill", item: "[data-skill]", table: "Skills list", inner: (row) => within(row).getByRole("button", { name: /^(Copy .* to my skills|History of )/ }) },
  { tab: "tools", region: "Tool catalogue", kind: "tool", item: "[data-tool]", table: "Tools list" },
  { tab: "mcp", region: "MCP servers", kind: "mcp", item: "[data-server]", table: "MCP servers list", inner: (row) => row.querySelector<HTMLElement>("summary") ?? within(row).getByRole("button", { name: /Change to/ }) },
];

async function show(page: Page, view: "List view" | "Grid view") {
  const demo = createDemoBackend({ validate: true });
  window.location.hash = `#/settings?tab=${page.tab}`;
  const ui = render(<App connection={{ mode: "demo", client: demo.client, label: "Demo data (in memory)", dispose: () => demo.client.close() }} />);
  const region = await waitFor(() => ui.getByRole("region", { name: page.region }));
  fireEvent.click(within(region).getByRole("button", { name: view }));
  const row = await waitFor(() => {
    const found = region.querySelector<HTMLElement>(`${view === "List view" ? "tr" : "li"}${page.item}`);
    expect(found).not.toBeNull();
    return found!;
  });
  return { region, row };
}

describe.each(PAGES)("the $tab tab", (page) => {
  test.each(["List view", "Grid view"] as const)("(%s) a click on a plain cell opens the inspect dialog of the item", async (view) => {
    const { row } = await show(page, view);
    expect(inspectDialog()).toBeNull();
    fireEvent.click(view === "List view" ? row.querySelectorAll("td")[1]! : row);
    await waitFor(() => expect(inspectDialog()?.getAttribute("data-inspect")).toBe(page.kind));
  });

  test.skipIf(page.inner === undefined).each(["List view", "Grid view"] as const)("(%s) a click on a button inside it does not open the dialog", async (view) => {
    const { row } = await show(page, view);
    fireEvent.click(page.inner!(row));
    expect(inspectDialog()).toBeNull();
  });

  test("the table sits in ScrollPages, whose box locks the header", async () => {
    const { region } = await show(page, "List view");
    // grouped Tools draws one table per group, all in the one box
    for (const table of within(region).getAllByRole("table", { name: page.table })) {
      const box = table.closest("[data-slot=scroll-pages]");
      expect(box?.className).toContain("[&_[data-slot=table-header]_th]:sticky");
      // no other overflow box between the table and the page box
      for (let node = table.parentElement; node !== null && node !== box; node = node.parentElement) {
        if (node.dataset["slot"] !== "table-container") {
          expect(node.className).not.toMatch(/overflow-(auto|y-auto|hidden|scroll)/);
        }
      }
    }
  });
});
