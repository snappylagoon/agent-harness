import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { App } from "@agent-harness/app/App";
import type { Connection } from "@agent-harness/app/connection/Connect";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";

import { cleanup, fireEvent, render, waitFor, waitUntilGone, within } from "./Dom";

// Settings > Sessions > Archived in the DOM, on the demo world: the list, search and filters, Restore, Delete with its confirmation, ticking (all, a range),
// bulk Restore and Delete, Delete all archived, and a partial failure. Registered by `Ui.test.tsx`.

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const ADDRESS = "#/settings?tab=types&view=archived";

/** `Live` and the archived `Old 1` to `Old 4`, oldest archived first (so the list shows Old 4 first). */
async function seed(): Promise<{ connection: Connection; ids: Record<string, string> }> {
  const demo = createDemoBackend({ validate: true });
  const connection: Connection = { mode: "demo", client: demo.client, label: "Demo data (in memory)", dispose: () => demo.client.close() };
  const ids: Record<string, string> = {};
  for (const title of ["Live", "Old 1", "Old 2", "Old 3", "Old 4"]) {
    ids[title] = (await connection.client.sessions.create({ title })).session.id;
    await pause(5);
  }
  for (const title of ["Old 1", "Old 2", "Old 3", "Old 4"]) {
    await connection.client.sessions.update({ sessionId: ids[title]!, state: "closed" });
    await pause(5);
  }
  return { connection, ids };
}

async function openArchived(connection: Connection) {
  window.location.hash = ADDRESS;
  const view = render(<App connection={connection} />);
  const region = await waitFor(() => view.getByRole("region", { name: "Archived sessions" }));
  await waitFor(() => within(region).getByText("Old 4"));
  const titles = (): string[] => [...region.querySelectorAll("tbody tr")].map((row) => row.querySelector("a")?.textContent ?? "");
  const dialog = () => within(document.body).getByRole("alertdialog");
  return { view, region, titles, dialog, tick: (title: string): void => void fireEvent.click(within(region).getByLabelText(`Select ${title}`)), press: (name: string | RegExp): void => void fireEvent.click(within(region).getByRole("button", { name })) };
}

const stateOf = async (connection: Connection, id: string) => (await connection.client.sessions.get({ sessionId: id })).session.state;
const count = async (connection: Connection) => (await connection.client.sessions.list({})).items.length;

export function archivedSessionsTests(): void {
  beforeEach(() => {
    window.location.hash = "";
  });
  afterEach(() => cleanup());

  describe("Settings > Sessions > Archived", () => {
    test("lists every archived session, newest first, and not the live one", async () => {
      const { connection } = await seed();
      const page = await openArchived(connection);
      expect(page.titles()).toEqual(["Old 4", "Old 3", "Old 2", "Old 1"]);
      expect(within(page.region).getByText("4 of 4 archived")).toBeTruthy();
    });

    test("the search narrows the list", async () => {
      const { connection } = await seed();
      const page = await openArchived(connection);
      fireEvent.change(within(page.region).getByLabelText("Search archived sessions"), { target: { value: "old 2" } });
      await waitFor(() => expect(page.titles()).toEqual(["Old 2"]));
    });

    test("the kind filter keeps the chats", async () => {
      const { connection } = await seed();
      const page = await openArchived(connection);
      fireEvent.click(within(page.region).getByRole("button", { name: "Sub-agents" }));
      await waitFor(() => within(page.region).getByText("No archived session matches."));
      fireEvent.click(within(page.region).getByRole("button", { name: "Chats" }));
      await waitFor(() => expect(page.titles()).toHaveLength(4));
    });

    test("Restore puts the session back at once", async () => {
      const { connection, ids } = await seed();
      const page = await openArchived(connection);
      fireEvent.click(within(page.region).getByLabelText("Restore Old 3"));
      await waitFor(() => expect(page.titles()).toEqual(["Old 4", "Old 2", "Old 1"]));
      expect(await stateOf(connection, ids["Old 3"]!)).toBe("active");
    });

    test.each([
      ["Cancel", 5],
      ["Delete", 4],
    ])("Delete of a row asks first: %s leaves %i sessions", async (button, left) => {
      const { connection } = await seed();
      const page = await openArchived(connection);
      fireEvent.click(within(page.region).getByLabelText("Delete Old 1"));
      const dialog = within(await waitFor(() => page.dialog()));
      expect(dialog.getByText(/"Old 1"/)).toBeTruthy();
      expect(dialog.getByText(/cannot be undone/)).toBeTruthy();
      fireEvent.click(dialog.getByRole("button", { name: button }));
      await waitUntilGone(() => document.body.querySelector("[role=alertdialog]"));
      await waitFor(async () => expect(await count(connection)).toBe(left));
    });

    test("select all, then Delete selected states the count and deletes them all", async () => {
      const { connection } = await seed();
      const page = await openArchived(connection);
      fireEvent.click(within(page.region).getByLabelText("Select all shown"));
      await waitFor(() => within(page.region).getByText("4 selected"));
      page.press("Delete selected");
      const dialog = within(await waitFor(() => page.dialog()));
      expect(dialog.getByText("Delete 4 archived sessions?")).toBeTruthy();
      expect(dialog.getByText(/cannot be undone/)).toBeTruthy();
      fireEvent.click(dialog.getByRole("button", { name: "Delete 4" }));
      await waitFor(() => within(page.region).getByText(/No archived sessions/));
      expect(await count(connection)).toBe(1);
    });

    test("a shift-click ticks the range between two rows", async () => {
      const { connection } = await seed();
      const page = await openArchived(connection);
      page.tick("Old 4");
      fireEvent.click(within(page.region).getByLabelText("Select Old 2"), { shiftKey: true });
      await waitFor(() => within(page.region).getByText("3 selected"));
      expect((within(page.region).getByLabelText("Select Old 1") as HTMLElement).getAttribute("aria-checked")).toBe("false");
    });

    test("a click on a row opens its detail; the checkbox does not, and the header is locked", async () => {
      const { connection } = await seed();
      const page = await openArchived(connection);
      const row = page.region.querySelector<HTMLElement>("tbody tr")!;
      expect(page.region.querySelector("[data-slot=scroll-pages]")!.className).toContain("[data-slot=table-header]_th]:sticky");
      fireEvent.click(within(row).getByLabelText(/^Select /));
      expect(document.body.querySelector("[data-slot=detail-dialog]")).toBeNull();
      fireEvent.click(row.querySelectorAll("td")[3]!);
      const dialog = within(await waitFor(() => within(document.body).getByRole("dialog")));
      expect(dialog.getByText("Parent session")).toBeTruthy();
      expect(dialog.getByText("Agent")).toBeTruthy();
    });

    test("Restore selected restores the ticked ones", async () => {
      const { connection, ids } = await seed();
      const page = await openArchived(connection);
      page.tick("Old 1");
      page.tick("Old 2");
      page.press("Restore selected");
      await waitFor(() => expect(page.titles()).toEqual(["Old 4", "Old 3"]));
      expect(await stateOf(connection, ids["Old 1"]!)).toBe("active");
    });

    test("Delete all archived asks with the total, and leaves the live session", async () => {
      const { connection } = await seed();
      const page = await openArchived(connection);
      page.press("Delete all archived");
      const dialog = within(await waitFor(() => page.dialog()));
      expect(dialog.getByText("Delete all 4 archived sessions?")).toBeTruthy();
      fireEvent.click(dialog.getByRole("button", { name: "Delete 4" }));
      await waitFor(() => within(page.region).getByText(/No archived sessions/));
      expect((await connection.client.sessions.list({})).items.map((item) => item.title)).toEqual(["Live"]);
    });

    test("a failed delete is listed and the others are still deleted", async () => {
      const { connection, ids } = await seed();
      const real = connection.client.sessions.delete.bind(connection.client.sessions);
      connection.client.sessions.delete = (async (params: { sessionId: string }) => {
        if (params.sessionId === ids["Old 2"]) {
          throw new Error("a turn is running");
        }
        return real(params);
      }) as typeof connection.client.sessions.delete;
      const page = await openArchived(connection);
      page.press("Delete all archived");
      fireEvent.click(within(await waitFor(() => page.dialog())).getByRole("button", { name: "Delete 4" }));
      const alert = within(await waitFor(() => within(page.region).getByRole("alert", { name: "Some sessions failed" })));
      expect(alert.getByText(/3 of 4 deleted; 1 failed/)).toBeTruthy();
      expect(alert.getByText(/Old 2: a turn is running/)).toBeTruthy();
      await waitFor(() => expect(page.titles()).toEqual(["Old 2"]));
      fireEvent.click(alert.getByRole("button", { name: "Dismiss" }));
      await waitFor(() => within(page.region).getByText("1 selected"));
    });
  });
}
