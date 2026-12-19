import { afterEach, expect, spyOn, test } from "bun:test";
import { cleanup, fireEvent, releaseDom, render, waitFor, within } from "./Dom";
import { App } from "@agent-harness/app/App";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import type { Connection } from "@agent-harness/app/connection/Connect";
import { resetPluginState } from "@agent-harness/app/lib/PluginState";
import { resetLayouts } from "@agent-harness/app/features/layout/LayoutStore";

releaseDom();
afterEach(() => { cleanup(); resetPluginState(); resetLayouts(); });

test("the preview command on a fresh chat never creates a session or sends a turn", async () => {
  resetPluginState(); resetLayouts();
  const demo = createDemoBackend({ validate: false });
  const start = spyOn(demo.client.turns, "start");
  const create = spyOn(demo.client.sessions, "create");
  const run = spyOn(demo.client.commands, "run");
  try {
    window.location.hash = "#/chats/new";
    const ui = render(<App connection={{ mode: "demo", client: demo.client, label: "test", dispose: () => demo.client.close() } as unknown as Connection} />);
    const box = await waitFor(() => {
      const area = ui.container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message"]');
      if (area === null) throw new Error("composer not ready");
      return area;
    });
    fireEvent.change(box, { target: { value: "/test-chat-messages" } });
    fireEvent.click(within(ui.container).getByRole("button", { name: "Send", exact: true }));
    await waitFor(() => expect(ui.container.querySelector("[data-slot=test-chat-messages]")).not.toBeNull());
    expect([create.mock.calls.length, start.mock.calls.length, run.mock.calls.length]).toEqual([0, 0, 0]);
    expect(box.value).toBe("");
    fireEvent.click(within(ui.container).getByRole("button", { name: "Remove test messages" }));
    expect(ui.container.querySelector("[data-slot=test-chat-messages]")).toBeNull();
  } finally { start.mockRestore(); create.mockRestore(); run.mockRestore(); demo.client.close(); }
}, 30000);
