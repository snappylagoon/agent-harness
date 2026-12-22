import { afterEach, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";

import { cleanup, fireEvent, render, waitFor, within } from "./Dom";
import { replaceEditorText } from "./EditorDom";

import { App } from "@agent-harness/app/App";
import type { Connection } from "@agent-harness/app/connection/Connect";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";

setDefaultTimeout(30_000);

beforeAll(async () => {
  await Promise.all([import("@agent-harness/app/screens/settings/SettingsScreen"), import("@agent-harness/app/features/settings/SystemPromptCodeMirror")]);
}, 60_000);

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

async function open(options: { setFails?: boolean } = {}) {
  const demo = createDemoBackend({ validate: true });
  const calls: Record<string, unknown>[] = [];
  const api = demo.client.systemPrompt;
  const set = api.set.bind(api);
  api.set = ((input: Record<string, unknown>) => {
    calls.push(input);
    return options.setFails === true ? Promise.reject(new Error("system_prompt_too_large: too big")) : set(input as never);
  }) as never;
  const connection: Connection = { mode: "demo", client: demo.client, label: "Demo data (in memory)", dispose: () => demo.client.close() };
  window.location.hash = "#/settings?tab=types&view=general";
  const view = render(<App connection={connection} />);
  const group = await waitFor(() => within(view.container).getByRole("group", { name: "System prompt", hidden: true }));
  const body = within(document.body);
  const sources = (): string[] => [...group.querySelectorAll("[data-slot=system-prompt-source]")].map((one) => one.textContent ?? "");
  const dialog = async (): Promise<HTMLElement> => await waitFor(() => body.getByRole("dialog"));
  const show = async (tab: "In use" | "Add" | "Replace"): Promise<HTMLElement> => {
    if (body.queryByRole("dialog") === null) fireEvent.click(within(group).getByRole("button", { name: "View or edit the system prompt" }));
    const found = await dialog();
    fireEvent.click(within(found).getByRole("button", { name: tab }));
    return found;
  };
  const editor = async (name: string): Promise<HTMLElement> => await waitFor(() => body.getByRole("textbox", { name }));
  const button = (name: string): HTMLButtonElement => body.getByRole("button", { name }) as HTMLButtonElement;
  return { group, sources, show, editor, button, calls, body };
}

describe("the system prompt in Settings, Sessions, General", () => {
  test("the row says Built-in and the short hint, and the dialog says it saves at once", async () => {
    const ui = await open();
    expect(ui.sources()).toEqual(["Built-in"]);
    expect(within(ui.group).getByText("Applies to every session, from the next message.")).toBeTruthy();
    const dialog = await ui.show("In use");
    expect(within(dialog).getByText(/Saved immediately/)).toBeTruthy();
    expect(within(dialog).getByLabelText("System prompt in use").textContent).toContain("You are a careful assistant.");
  });

  test("Add saves the addition at once, and In use shows it after the built-in text", async () => {
    const ui = await open();
    const dialog = await ui.show("Add");
    replaceEditorText(await ui.editor("Add"), "Be brief.");
    await waitFor(() => expect(ui.button("Save").disabled).toBe(false));
    fireEvent.click(ui.button("Save"));
    await waitFor(() => expect(ui.sources()).toEqual(["Added to"]));
    expect(ui.calls).toEqual([{ addition: "Be brief." }]);
    fireEvent.click(within(dialog).getByRole("button", { name: "In use" }));
    expect((await waitFor(() => within(dialog).getByLabelText("System prompt in use"))).textContent).toMatch(/unsure\.\s+Be brief\./);
  });

  test("clearing the addition and saving removes it", async () => {
    const ui = await open();
    await ui.show("Add");
    replaceEditorText(await ui.editor("Add"), "Be brief.");
    fireEvent.click(ui.button("Save"));
    await waitFor(() => expect(ui.sources()).toEqual(["Added to"]));
    replaceEditorText(await ui.editor("Add"), "");
    await waitFor(() => expect(ui.button("Save").disabled).toBe(false));
    fireEvent.click(ui.button("Save"));
    await waitFor(() => expect(ui.sources()).toEqual(["Built-in"]));
    expect(ui.calls[1]).toEqual({ addition: null });
  });

  test("Replace starts from the built-in text, and Reset asks first and then removes the replacement", async () => {
    const ui = await open();
    await ui.show("Replace");
    const box = await ui.editor("Replace");
    await waitFor(() => expect(box.textContent).toContain("You are a careful assistant."));
    expect(ui.button("Reset").disabled).toBe(true);
    replaceEditorText(box, "Only this.");
    fireEvent.click(ui.button("Save"));
    await waitFor(() => expect(ui.sources()).toEqual(["Replaced"]));
    await waitFor(() => expect(ui.button("Reset").disabled).toBe(false));
    fireEvent.click(ui.button("Reset"));
    const confirm = await waitFor(() => ui.body.getByRole("alertdialog"));
    expect(ui.calls).toEqual([{ replacement: "Only this." }]);
    fireEvent.click(within(confirm).getByRole("button", { name: "Reset" }));
    await waitFor(() => expect(ui.sources()).toEqual(["Built-in"]));
    expect(ui.calls[1]).toEqual({ replacement: null });
  });

  test("a refused save shows the host's words and keeps the text", async () => {
    const ui = await open({ setFails: true });
    await ui.show("Add");
    replaceEditorText(await ui.editor("Add"), "Be brief.");
    fireEvent.click(ui.button("Save"));
    await waitFor(() => ui.body.getByText(/too big/));
    expect((await ui.editor("Add")).textContent).toContain("Be brief.");
    expect(ui.button("Save").disabled).toBe(false);
  });
});
