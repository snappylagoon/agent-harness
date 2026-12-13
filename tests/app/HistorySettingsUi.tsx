import { afterEach, describe, expect, test } from "bun:test";

import { App } from "@agent-harness/app/App";
import type { Connection } from "@agent-harness/app/connection/Connect";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";

import { cleanup, fireEvent, render, waitFor, waitUntilGone, within } from "./Dom";

// The history of the two settings kinds in the DOM, on the demo world: a session type's stored settings (Settings, Sessions tab) and a session's own
// overrides (the session settings dialog). Registered by `Ui.test.tsx`.

const body = () => within(document.body);

function connect() {
  const demo = createDemoBackend({ validate: true });
  const restores: Record<string, unknown>[] = [];
  const settings = demo.client.sessionTypes.settings;
  const restore = settings.restore.bind(settings);
  settings.restore = ((params: Record<string, unknown>) => {
    restores.push(params);
    return restore(params as never);
  }) as never;
  const connection: Connection = { mode: "demo", client: demo.client, label: "Demo data (in memory)", dispose: () => demo.client.close() };
  return { connection, restores };
}

const setType = (connection: Connection, steps: number) => connection.client.sessionTypes.settings.update({ code: "chat", config: { agent: { budget: { maxSteps: steps } } }, replace: true });

async function openTypeHistory(connection: Connection) {
  window.location.hash = "#/settings";
  const view = render(<App connection={connection} />);
  fireEvent.click(await waitFor(() => view.getByRole("tab", { name: "Sessions" })));
  fireEvent.click(await waitFor(() => view.getByRole("button", { name: "Show history" })));
  await waitFor(() => view.getByRole("list", { name: "Versions" }));
  return view;
}

export function historySettingsTests(): void {
  describe("history of the settings kinds", () => {
    afterEach(() => cleanup());

    test("the type view lists its versions and a restore passes the stored version as expectedVersion", async () => {
      const { connection, restores } = connect();
      await setType(connection, 4); // v2
      const view = await openTypeHistory(connection);
      expect(within(view.getByRole("list", { name: "Versions" })).getAllByRole("listitem")).toHaveLength(2);
      fireEvent.click(view.getByRole("button", { name: "Restore version 1" }));
      const dialog = await waitFor(() => body().getByRole("alertdialog"));
      fireEvent.click(await waitFor(() => within(dialog).getByRole("button", { name: "Restore" })));
      await waitFor(() => expect(restores).toHaveLength(1));
      expect(restores[0]).toMatchObject({ code: "chat", version: 1, expectedVersion: 2 });
      await waitUntilGone(() => body().queryByRole("alertdialog"));
      await waitFor(() => view.getByRole("button", { name: "Restore version 2" })); // the restore is v3
      expect((await connection.client.sessionTypes.settings.get({ code: "chat" })).settings?.version).toBe(3);
    });

    test("a stale restore shows settings_version_conflict inline and keeps the dialog open", async () => {
      const { connection } = connect();
      await setType(connection, 4);
      const view = await openTypeHistory(connection);
      fireEvent.click(view.getByRole("button", { name: "Restore version 1" }));
      const dialog = await waitFor(() => body().getByRole("alertdialog"));
      await setType(connection, 6); // another writer: v3
      fireEvent.click(await waitFor(() => within(dialog).getByRole("button", { name: "Restore" })));
      const alert = await waitFor(() => within(dialog).getByRole("alert"));
      expect(alert.textContent).toContain("(settings_version_conflict)");
    });

    test("the session settings list its override versions and a compare shows the server's hunks", async () => {
      const { connection } = connect();
      const { session } = await connection.client.sessions.create({});
      await connection.client.sessions.settings.update({ sessionId: session.id, config: { agent: { budget: { maxSteps: 3 } } }, replace: true });
      await connection.client.sessions.settings.update({ sessionId: session.id, config: { agent: { budget: { maxSteps: 5 } } }, replace: true, expectedVersion: 1 });
      window.location.hash = `#/sessions/${session.id}`;
      const view = render(<App connection={connection} />);
      fireEvent.click(await waitFor(() => view.getByRole("button", { name: "Session settings" })));
      const dialog = await waitFor(() => body().getByRole("dialog", { name: "Session settings" }));
      fireEvent.click(await waitFor(() => within(dialog).getByRole("button", { name: "Show history" })));
      const list = await waitFor(() => within(dialog).getByRole("list", { name: "Versions" }));
      expect(within(list).getAllByRole("listitem")).toHaveLength(2);
      fireEvent.click(within(list).getByRole("checkbox", { name: "Select version 1" }));
      fireEvent.click(within(list).getByRole("checkbox", { name: "Select version 2" }));
      const region = await waitFor(() => within(dialog).getByRole("region", { name: "Changes from v1 to v2" }));
      await waitFor(() => expect(region.textContent).toContain("maxSteps"));
    });
  });
}
