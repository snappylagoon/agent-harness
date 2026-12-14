import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { App } from "@agent-harness/app/App";
import { Boot } from "@agent-harness/app/Boot";
import type { Connection, ConnectProgress } from "@agent-harness/app/connection/Connect";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";

import { cleanup, fireEvent, render, waitFor, waitUntilGone, within } from "./Dom";

// All sessions (the list), boot states. One DOM per process: registered by Ui.test.tsx, which owns that file.

const demoConnection = (): Connection => {
  const demo = createDemoBackend({ validate: true });
  return { mode: "demo", client: demo.client, label: "Demo data (in memory)", dispose: () => demo.client.close() };
};

export function sessionsTests(): void {
  beforeEach(() => {
    window.location.hash = "";
  });
  afterEach(() => cleanup());

  describe("sessions list", () => {
    test("an empty list shows the empty state", async () => {
      window.location.hash = "#/sessions/all";
      const view = render(<App connection={demoConnection()} />);
      await waitFor(() => view.getByText("No sessions yet"));
      expect(view.getByText("Create one to start.")).toBeTruthy();
    });

    test.each([
      ["Cancel", 1],
      ["Delete", 0],
    ])("delete asks first: %s leaves %i session(s)", async (button, left) => {
      const connection = demoConnection();
      await connection.client.sessions.create({ title: "Old notes" });
      window.location.hash = "#/sessions/all";
      const view = render(<App connection={connection} />);
      fireEvent.click(await view.findByLabelText("Delete Old notes"));
      const dialog = within(await waitFor(() => view.getByRole("alertdialog", { hidden: true })));
      expect(dialog.getByText("Delete this session?")).toBeTruthy();
      expect(await connection.client.sessions.list({})).toMatchObject({ items: [{ title: "Old notes" }] });
      fireEvent.click(dialog.getByText(button));
      await waitFor(async () => expect((await connection.client.sessions.list({})).items).toHaveLength(left));
    });
  });

  describe("boot", () => {
    test("a failed start shows the reason, and Try again starts over", async () => {
      // A Tauri plan outside Tauri fails to start the engine: the screen says so instead of staying blank.
      const view = render(<Boot plan={{ mode: "tauri" }} />);
      const alert = await waitFor(() => view.getByRole("alert"));
      expect(within(alert).getByText("The engine did not start")).toBeTruthy();
      fireEvent.click(view.getByText("Try again"));
      await waitFor(() => view.getByRole("alert"));
    });

    test("a crash after the engine was ready shows the failed screen with the reason and its output, and Try again starts a new engine", async () => {
      const progresses: ConnectProgress[] = [];
      const connector = async (_plan: unknown, progress: ConnectProgress = () => undefined): Promise<Connection> => {
        progresses.push(progress);
        progress({ phase: "ready", url: "http://127.0.0.1:1" });
        return demoConnection();
      };
      const view = render(<Boot plan={{ mode: "tauri" }} connector={connector} />);
      await waitFor(() => expect(progresses).toHaveLength(1));
      await waitFor(() => view.getByRole("navigation", { name: "Shell" }));
      progresses[0]!({ phase: "failed", reason: "the sidecar exited (code 137, signal none)", log: ["stderr: fatal: out of memory"] });
      const alert = await waitFor(() => view.getByRole("alert"));
      expect(within(alert).getByText("the sidecar exited (code 137, signal none)")).toBeTruthy();
      expect(view.getByLabelText("Engine log").textContent).toContain("fatal: out of memory");
      fireEvent.click(view.getByText("Try again"));
      await waitFor(() => expect(progresses).toHaveLength(2));
      await waitUntilGone(() => view.queryByRole("alert"));
    });
  });
}
