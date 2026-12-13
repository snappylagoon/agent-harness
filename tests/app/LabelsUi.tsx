import { afterEach, describe, expect, test } from "bun:test";

import type { AgentClient } from "@agent-harness/client-sdk";

import { App } from "@agent-harness/app/App";
import type { Connection } from "@agent-harness/app/connection/Connect";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";

import { cleanup, fireEvent, render, waitFor, waitUntilGone, within } from "./Dom";

// The labels manager of the Memory screen and the pickers that use the registry, in the DOM on the demo world. Registered by `Ui.test.tsx`.

const connect = (options: { operator?: boolean } = {}): Connection => {
  const demo = createDemoBackend({ validate: true, ...options });
  return { mode: "demo", client: demo.client, label: "Demo data (in memory)", dispose: () => demo.client.close() };
};

async function openLabels(connection: Connection = connect()) {
  window.location.hash = "#/memory?tab=labels";
  const view = render(<App connection={connection} />);
  await waitFor(() => view.getByRole("button", { name: "Add label" }));
  return { view, client: connection.client as AgentClient };
}

const row = (view: ReturnType<typeof render>, name: string): HTMLElement => view.container.querySelector(`tr[data-label="${name}"]`) as HTMLElement;

/** A session with one fact that has the category `infra` as its kind; `ops` is a tag nothing carries yet. */
async function carried(connection: Connection) {
  const client = connection.client;
  await client.memory.labels.create({ name: "infra", purpose: "category" });
  await client.memory.labels.create({ name: "ops" });
  const { session } = await client.sessions.create({ title: "Pets" });
  const started = await client.turns.start({ sessionId: session.id, message: "hello" });
  for await (const _event of client.turns.follow({ sessionId: session.id, turnId: started.turn!.id })) {
    void _event;
  }
  await client.memory.facts.add({ sessionId: session.id, kind: "infra", statement: "the cluster is in Lisbon" });
  return { session };
}

export function labelsTests(): void {
  describe("memory labels manager", () => {
    afterEach(() => cleanup());

    test("the system labels are listed, locked and cannot be deleted", async () => {
      const ui = await openLabels();
      const fact = row(ui.view, "fact");
      expect(within(fact).getByText("System")).toBeTruthy();
      expect(within(fact).queryByRole("button", { name: "Delete fact" })).toBeNull();
      expect(within(fact).getByRole("button", { name: "Edit fact" })).toBeTruthy();
      expect(["decision", "fact", "preference", "procedure"].map((name) => row(ui.view, name) !== null)).toEqual([true, true, true, true]);
    });

    test("a label is added with its description and listed", async () => {
      const ui = await openLabels();
      fireEvent.click(ui.view.getByRole("button", { name: "Add label" }));
      const dialog = within(await waitFor(() => ui.view.getByRole("dialog", { name: "Add a label" })));
      fireEvent.change(dialog.getByLabelText("Label name"), { target: { value: "Billing" } });
      fireEvent.change(dialog.getByLabelText("Label description"), { target: { value: "money matters" } });
      fireEvent.click(dialog.getByRole("button", { name: "Add" }));
      await waitFor(() => ui.view.getByText("Label added."));
      await waitFor(() => expect(row(ui.view, "billing")).not.toBeNull());
      expect(within(row(ui.view, "billing")).getByText("money matters")).toBeTruthy();
      expect((await ui.client.memory.labels.list({})).items.find((label) => label.name === "billing")).toMatchObject({ origin: "user", purpose: "tag" });
    });

    test("a name that is taken is refused in place", async () => {
      const ui = await openLabels();
      fireEvent.click(ui.view.getByRole("button", { name: "Add label" }));
      const dialog = within(await waitFor(() => ui.view.getByRole("dialog", { name: "Add a label" })));
      fireEvent.change(dialog.getByLabelText("Label name"), { target: { value: "Fact" } });
      fireEvent.click(dialog.getByRole("button", { name: "Add" }));
      await waitFor(() => expect(dialog.getByRole("alert").textContent).toContain("exists"));
    });

    test("a system label can have its description edited, and not its name", async () => {
      const ui = await openLabels();
      fireEvent.click(within(row(ui.view, "fact")).getByRole("button", { name: "Edit fact" }));
      const dialog = within(await waitFor(() => ui.view.getByRole("dialog", { name: "Edit a system label" })));
      expect((dialog.getByLabelText("Label name") as HTMLInputElement).disabled).toBe(true);
      fireEvent.change(dialog.getByLabelText("Label description"), { target: { value: "true things" } });
      fireEvent.click(dialog.getByRole("button", { name: "Save" }));
      await waitFor(() => ui.view.getByText("Label saved."));
      expect((await ui.client.memory.labels.list({})).items.find((label) => label.name === "fact")?.description).toBe("true things");
    });

    test("a label no fact carries is deleted after a confirmation", async () => {
      const connection = connect();
      await connection.client.memory.labels.create({ name: "temp" });
      const ui = await openLabels(connection);
      fireEvent.click(await waitFor(() => within(row(ui.view, "temp")).getByRole("button", { name: "Delete temp" })));
      const dialog = within(await waitFor(() => ui.view.getByRole("alertdialog")));
      expect(dialog.getByText(/No fact carries it/)).toBeTruthy();
      fireEvent.click(dialog.getByRole("button", { name: "Delete label" }));
      await waitUntilGone(() => row(ui.view, "temp"));
    });

    test("a label that facts carry offers to move them to another label", async () => {
      const connection = connect();
      const { session } = await carried(connection);
      const ui = await openLabels(connection);
      await waitFor(() => expect(within(row(ui.view, "infra")).getByText("1")).toBeTruthy());
      fireEvent.click(within(row(ui.view, "infra")).getByRole("button", { name: "Delete infra" }));
      const dialog = within(await waitFor(() => ui.view.getByRole("alertdialog")));
      expect(dialog.getByText(/One fact carries it/)).toBeTruthy();
      expect((dialog.getByRole("button", { name: "Delete label" }) as HTMLButtonElement).disabled).toBe(true);
      fireEvent.click(dialog.getByRole("combobox", { name: "Move the facts to" }));
      fireEvent.click(await waitFor(() => within(document.body).getByRole("option", { name: "decision" })));
      fireEvent.click(dialog.getByRole("button", { name: "Delete label" }));
      await waitUntilGone(() => row(ui.view, "infra"));
      expect((await connection.client.memory.facts.list({ sessionId: session.id })).items[0]?.kind).toBe("decision");
    });

    test("a tag that facts carry can be taken off them", async () => {
      const connection = connect();
      const { session } = await carried(connection);
      const fact = (await connection.client.memory.facts.list({ sessionId: session.id })).items[0]!;
      await connection.client.memory.facts.edit({ memoryId: fact.id, tags: ["ops"] });
      const ui = await openLabels(connection);
      await waitFor(() => within(row(ui.view, "ops")).getByText("1"));
      fireEvent.click(within(row(ui.view, "ops")).getByRole("button", { name: "Delete ops" }));
      const dialog = within(await waitFor(() => ui.view.getByRole("alertdialog")));
      fireEvent.click(dialog.getByRole("radio", { name: /Take it off the facts/ }));
      fireEvent.click(dialog.getByRole("button", { name: "Delete label" }));
      await waitUntilGone(() => row(ui.view, "ops"));
      expect((await connection.client.memory.facts.list({ sessionId: session.id })).items[0]?.tags).toEqual([]);
    });

    test("a token that may not administer memory sees the refusal in place", async () => {
      const ui = await openLabels(connect({ operator: false }));
      fireEvent.click(ui.view.getByRole("button", { name: "Add label" }));
      const dialog = within(await waitFor(() => ui.view.getByRole("dialog", { name: "Add a label" })));
      fireEvent.change(dialog.getByLabelText("Label name"), { target: { value: "x" } });
      fireEvent.click(dialog.getByRole("button", { name: "Add" }));
      await waitFor(() => expect(dialog.getByRole("alert").textContent).toContain("administer"));
    });
  });

  describe("the fact pickers use the registry", () => {
    afterEach(() => cleanup());

    async function openFacts(mode: "off" | "existing" | "create") {
      const connection = connect();
      const { session } = await carried(connection);
      await connection.client.sessions.settings.update({ sessionId: session.id, config: { operations: { memory: { options: { labels: { mode } } } } } });
      window.location.hash = `#/memory?session=${session.id}`;
      const view = render(<App connection={connection} />);
      await waitFor(() => view.getByText("the cluster is in Lisbon"));
      return { view, connection, session };
    }

    test("the kinds offered are the categories, and a new kind may be typed where new labels are allowed", async () => {
      const ui = await openFacts("create");
      fireEvent.click(ui.view.getByRole("button", { name: "Add fact" }));
      const dialog = within(await waitFor(() => ui.view.getByRole("dialog", { name: "Add a fact" })));
      await waitFor(() => dialog.getByRole("button", { name: "infra" }));
      expect(dialog.queryByRole("button", { name: "ops" })).toBeNull();
      expect(dialog.getByLabelText("New kind")).toBeTruthy();
    });

    test("only existing labels: no new kind can be typed", async () => {
      const ui = await openFacts("existing");
      fireEvent.click(ui.view.getByRole("button", { name: "Add fact" }));
      const dialog = within(await waitFor(() => ui.view.getByRole("dialog", { name: "Add a fact" })));
      await waitFor(() => expect(dialog.getByText(/does not allow new kinds/)).toBeTruthy());
      expect(dialog.queryByLabelText("New kind")).toBeNull();
    });

    test("tags are chosen among the labels, and saved", async () => {
      const ui = await openFacts("existing");
      fireEvent.click(ui.view.getByRole("button", { name: "Edit" }));
      const dialog = within(await waitFor(() => ui.view.getByRole("dialog", { name: "Edit the fact" })));
      fireEvent.click(await waitFor(() => dialog.getByRole("button", { name: "ops" })));
      fireEvent.click(dialog.getByRole("button", { name: "Save" }));
      await waitFor(() => ui.view.getByText(/The old one is kept as history/));
      expect((await ui.connection.client.memory.facts.list({ sessionId: ui.session.id })).items[0]?.tags).toEqual(["ops"]);
    });
  });
}
