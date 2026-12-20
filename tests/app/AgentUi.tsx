import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { App } from "@agent-harness/app/App";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";

import { cleanup, fireEvent, render, waitFor, within } from "./Dom";


const body = () => within(document.body);

export function agentTests(): void {
  beforeEach(() => {
    window.location.hash = "";
  });
  afterEach(() => {
    cleanup();
  });

  describe("agent in the session settings", () => {
    test("it shows the bound agent and the ones it replaced, newest first", async () => {
      const demo = createDemoBackend({ validate: true });
      const connection = { mode: "demo" as const, client: demo.client, label: "Demo data (in memory)", dispose: () => demo.client.close() };
      const { session } = await connection.client.sessions.create({});
      await connection.client.sessions.agent.bind({ sessionId: session.id, agent: "reviewer" });
      await connection.client.sessions.agent.bind({ sessionId: session.id, agent: "explorer" });
      window.location.hash = `#/sessions/${session.id}`;
      const view = render(<App connection={connection} />);
      fireEvent.click(await waitFor(() => view.getByRole("button", { name: "Session settings" })));
      const dialog = await waitFor(() => body().getByRole("dialog", { name: "Session settings" }));
      const history = await waitFor(() => within(dialog).getByRole("list", { name: "Agent history" }));
      const rows = within(history).getAllByRole("listitem");
      expect(rows.map((row) => row.getAttribute("data-agent-row"))).toEqual(["explorer", "reviewer", "assistant"]);
      expect(rows.map((row) => within(row).getByText(/^(current|replaced)$/).textContent)).toEqual(["current", "replaced", "replaced"]);
    });
  });
}
