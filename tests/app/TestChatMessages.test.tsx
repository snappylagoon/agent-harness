import { afterEach, expect, spyOn, test } from "bun:test";
import { cleanup, fireEvent, releaseDom, render, waitFor, within } from "./Dom";
import { App } from "@agent-harness/app/App";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import type { Connection } from "@agent-harness/app/connection/Connect";
import { resetPluginState } from "@agent-harness/app/lib/PluginState";
import { chat, paste } from "./ComposerUi";
import { boxKey, readBox } from "@agent-harness/app/modules/ComposerApi";
import { resetLayouts } from "@agent-harness/app/features/layout/LayoutStore";

releaseDom();
afterEach(() => { cleanup(); resetPluginState(); resetLayouts(); localStorage.removeItem("agent-harness-theme"); document.documentElement.classList.remove("dark"); });

test.each([
  ["/test-chat-messages", "preview"],
  ["/theme dark", "theme"],
  ["/theme purple", "Usage:"],
  ["/rename Example", "Open a chat before running /rename."],
  ["/no-such-command", "Unknown command /no-such-command."],
])("fresh chat routes %s through commands without creating a turn", async (command, result) => {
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
    fireEvent.change(box, { target: { value: command } });
    fireEvent.click(within(ui.container).getByRole("button", { name: "Send", exact: true }));
    await waitFor(() => {
      expect(run).toHaveBeenCalledTimes(1);
      if (result === "preview") expect(ui.container.querySelector("[data-slot=test-chat-messages]")).not.toBeNull();
      else if (result === "theme") expect(document.documentElement.classList.contains("dark")).toBe(true);
      else expect(ui.container.textContent).toContain(result);
      expect(box.value).toBe(result === "preview" || result === "theme" ? "" : command);
    });
    expect([create.mock.calls.length, start.mock.calls.length]).toEqual([0, 0]);
    expect(run.mock.calls[0]?.[0].sessionId).toBeUndefined();
  } finally { start.mockRestore(); create.mockRestore(); run.mockRestore(); demo.client.close(); }
}, 30000);

test("an unknown command in an existing chat remains a failed command rather than a message", async () => {
  const demo = createDemoBackend({ validate: true });
  const ui = await chat(false, [], { connection: { mode: "demo", client: demo.client, label: "test", dispose: () => demo.client.close() } as unknown as Connection });
  const start = spyOn(demo.client.turns, "start");
  const run = spyOn(demo.client.commands, "run");
  try {
    fireEvent.change(ui.box, { target: { value: "/no-such-command" } });
    await waitFor(() => expect(document.body.textContent).toContain("No command matches."));
    fireEvent.keyDown(ui.box, { key: "Enter" });
    await waitFor(() => expect(ui.view.container.textContent).toContain("Unknown command /no-such-command."));
    expect(run.mock.calls[0]?.[0].sessionId).toBe(ui.sessionId);
    expect(start).not.toHaveBeenCalled();
    expect(ui.box.value).toBe("/no-such-command");
  } finally { start.mockRestore(); run.mockRestore(); demo.client.close(); }
}, 30000);

test("a command with staged attachments keeps its text and files without starting a turn", async () => {
  const demo = createDemoBackend({ validate: true });
  const ui = await chat(false, [], { connection: { mode: "demo", client: demo.client, label: "test", dispose: () => demo.client.close() } as unknown as Connection });
  const start = spyOn(demo.client.turns, "start");
  const run = spyOn(demo.client.commands, "run");
  try {
    paste(ui.box, "", [new File(["sample"], "sample.txt", { type: "text/plain" })]);
    fireEvent.change(ui.box, { target: { value: "/theme dark" } });
    fireEvent.click(ui.form.getByRole("button", { name: "Send", exact: true }));
    await waitFor(() => expect(document.body.textContent).toContain("Remove attachments before running a command."));
    expect([start.mock.calls.length, run.mock.calls.length]).toEqual([0, 0]);
    expect(readBox(boxKey(ui.sessionId)).files).toHaveLength(1);
    expect(ui.box.value).toBe("/theme dark");
  } finally { start.mockRestore(); run.mockRestore(); demo.client.close(); }
}, 30000);
