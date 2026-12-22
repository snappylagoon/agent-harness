import { afterEach, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";

import { choosePopupOption, cleanup, fireEvent, render, waitFor, within } from "./Dom";
import { replaceEditorText } from "./EditorDom";

import { App } from "@agent-harness/app/App";
import type { Connection } from "@agent-harness/app/connection/Connect";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";

setDefaultTimeout(30_000);

beforeAll(async () => {
  await Promise.all([
    import("@agent-harness/app/screens/settings/SettingsScreen"),
    import("@agent-harness/app/features/viewer/CodeViewer"),
    import("@agent-harness/app/features/changes/CodeMirrorDiff"),
  ]);
}, 60_000);

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

/** The dialog over the demo backend; `seed` saves those additions first, one version each. */
async function open(options: { setFails?: boolean; seed?: readonly string[] } = {}) {
  const demo = createDemoBackend({ validate: true });
  for (const addition of options.seed ?? []) await demo.client.systemPrompt.set({ addition });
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
  const dialog = async (): Promise<HTMLElement> => {
    if (body.queryByRole("dialog") === null) fireEvent.click(within(group).getByRole("button", { name: "View or edit the system prompt" }));
    return await waitFor(() => body.getByRole("dialog"));
  };
  const tab = async (name: "Prompt" | "Addition"): Promise<void> => {
    fireEvent.click(within(await dialog()).getByRole("button", { name }));
  };
  const editor = async (name: string): Promise<HTMLElement> => await waitFor(() => body.getByRole("textbox", { name }));
  const button = (name: string): HTMLButtonElement => within(document.body.querySelector<HTMLElement>("[data-slot=system-prompt-dialog]")!).getByRole("button", { name }) as HTMLButtonElement;
  const count = (): string => document.body.querySelector("[data-slot=system-prompt-count]")?.textContent ?? "none";
  const rows = (): string[] => [...document.body.querySelectorAll("[data-slot=system-prompt-history] button[data-version]")].map((one) => one.querySelector("span")?.textContent ?? "");
  const diff = async (): Promise<HTMLElement> => await waitFor(() => document.body.querySelector<HTMLElement>("[data-slot=system-prompt-diff] [data-slot=changes-diff] .cm-editor")!.closest<HTMLElement>("[data-slot=system-prompt-diff]")!);
  const save = async (text: string, name: "Prompt" | "Addition" = "Addition"): Promise<void> => {
    await tab(name);
    fireEvent.click(button("Edit"));
    replaceEditorText(await editor(name), text);
    fireEvent.click(await waitFor(() => button("Save")));
  };
  return { group, sources, dialog, tab, editor, button, calls, body, count, rows, diff, save };
}

describe("the system prompt in Settings, Sessions, General", () => {
  test("the row says Built-in and the short hint", async () => {
    const ui = await open();
    expect(ui.sources()).toEqual(["Built-in"]);
    expect(within(ui.group).getByText("Applies to every session, from the next message.")).toBeTruthy();
  });

  test("the dialog starts in view mode on the built-in text, in one CodeMirror view", async () => {
    const ui = await open();
    await ui.dialog();
    const box = await ui.editor("Prompt");
    await waitFor(() => expect(box.textContent).toContain("You are a careful assistant."));
    expect(box.getAttribute("aria-readonly")).toBe("true");
    expect(ui.button("Edit").getAttribute("aria-pressed")).toBe("false");
  });

  test("the view and edit switch keeps the text", async () => {
    const ui = await open();
    await ui.dialog();
    const box = await ui.editor("Prompt");
    await waitFor(() => expect(box.textContent).toContain("You are a careful assistant."));
    fireEvent.click(ui.button("Edit"));
    await waitFor(() => expect(box.getAttribute("aria-readonly")).toBeNull());
    expect(ui.button("Edit").getAttribute("aria-pressed")).toBe("true");
    expect((await ui.editor("Prompt")).textContent).toContain("You are a careful assistant.");
    expect(ui.body.queryByRole("button", { name: "Save" })).toBeNull();
  });

  test("an edit shows Save and the dot of the tab; Save sends both texts and adds a version", async () => {
    const ui = await open();
    await ui.dialog();
    expect(ui.count()).toBe("none");
    await ui.save("Be brief.");
    await waitFor(() => expect(ui.sources()).toEqual(["Added to"]));
    expect(ui.calls).toEqual([{ replacement: null, addition: "Be brief.", expectedRevision: "0" }]);
    await waitFor(() => expect(ui.count()).toBe("1"));
    expect(ui.body.queryByRole("button", { name: "Save" })).toBeNull();
  });

  test("clearing the addition and saving removes it and adds a version", async () => {
    const ui = await open({ seed: ["Be brief."] });
    await ui.dialog();
    await ui.tab("Addition");
    fireEvent.click(ui.button("Edit"));
    replaceEditorText(await ui.editor("Addition"), "");
    fireEvent.click(await waitFor(() => ui.button("Save")));
    await waitFor(() => expect(ui.sources()).toEqual(["Built-in"]));
    expect(ui.calls[0]).toMatchObject({ addition: null });
    await waitFor(() => expect(ui.count()).toBe("2"));
  });

  test("a refused save shows the host's words and keeps the text and the button", async () => {
    const ui = await open({ setFails: true });
    await ui.dialog();
    await ui.save("Be brief.");
    await waitFor(() => ui.body.getByText(/too big/));
    expect((await ui.editor("Addition")).textContent).toContain("Be brief.");
    expect(ui.button("Save").disabled).toBe(false);
  });

  test("Ctrl+S saves in edit mode", async () => {
    const ui = await open();
    await ui.dialog();
    await ui.tab("Addition");
    fireEvent.click(ui.button("Edit"));
    const box = await ui.editor("Addition");
    replaceEditorText(box, "Rule.");
    await waitFor(() => ui.button("Save"));
    fireEvent.keyDown(box, { key: "s", ctrlKey: true });
    await waitFor(() => expect(ui.sources()).toEqual(["Added to"]));
  });
});

describe("the history and the diff", () => {
  test("the history shows at most the last 8 versions and the Built-in row", async () => {
    const ui = await open({ seed: Array.from({ length: 10 }, (_, n) => `Rule ${n + 1}.`) });
    await ui.dialog();
    expect(ui.count()).toBe("8");
    fireEvent.click(ui.button("History"));
    await waitFor(() => expect(ui.rows()).toEqual(["v10", "v9", "v8", "v7", "v6", "v5", "v4", "v3", "Built-in"]));
  });

  test("the version in force is marked once", async () => {
    const ui = await open({ seed: ["One.", "Two."] });
    await ui.dialog();
    fireEvent.click(ui.button("History"));
    await waitFor(() => expect(document.body.querySelectorAll("[data-slot=system-prompt-in-force]")).toHaveLength(1));
    expect(document.body.querySelector("[data-version='2'] [data-slot=system-prompt-in-force]")).not.toBeNull();
  });

  test("selecting a row shows the diff against the previous version, and the same row again goes back", async () => {
    const ui = await open({ seed: ["One.", "Two."] });
    await ui.dialog();
    await ui.tab("Addition");
    fireEvent.click(ui.button("History"));
    fireEvent.click(await waitFor(() => document.body.querySelector<HTMLElement>("[data-version='2']")!));
    const shown = await ui.diff();
    expect(document.body.querySelector("[data-slot=system-prompt-diff]")!.getAttribute("data-against")).toBe("v1");
    expect(shown.querySelector(".cm-deletedLine")?.textContent).toContain("One.");
    expect(shown.querySelector(".cm-insertedLine")?.textContent).toContain("Two.");
    expect(ui.body.queryByRole("button", { name: "Restore" })).toBeNull();
    fireEvent.click(document.body.querySelector<HTMLElement>("[data-version='2']")!);
    await waitFor(() => expect(document.body.querySelector("[data-slot=system-prompt-diff]")).toBeNull());
    expect(document.body.querySelector("[data-slot=system-prompt-history]")).not.toBeNull();
  });

  test("the compare select changes what the diff is against", async () => {
    const ui = await open({ seed: ["One.", "Two.", "Three."] });
    await ui.dialog();
    await ui.tab("Addition");
    fireEvent.click(ui.button("History"));
    fireEvent.click(await waitFor(() => document.body.querySelector<HTMLElement>("[data-version='3']")!));
    await ui.diff();
    await choosePopupOption(ui.body.getByRole("combobox", { name: "Compare with" }), "v1");
    await waitFor(() => expect(document.body.querySelector("[data-slot=system-prompt-diff]")!.getAttribute("data-against")).toBe("v1"));
    expect(document.body.querySelector("[data-slot=system-prompt-diff]")!.querySelector(".cm-deletedLine")?.textContent).toContain("One.");
  });

  test("the version in force has no Restore; an older one restores both of its texts as a new version", async () => {
    const ui = await open({ seed: ["One.", "Two."] });
    await ui.dialog();
    await ui.tab("Addition");
    fireEvent.click(ui.button("History"));
    fireEvent.click(await waitFor(() => document.body.querySelector<HTMLElement>("[data-version='2']")!));
    await ui.diff();
    expect(ui.body.queryByRole("button", { name: "Restore" })).toBeNull();
    fireEvent.click(document.body.querySelector<HTMLElement>("[data-version='1']")!);
    fireEvent.click(await waitFor(() => ui.button("Restore")));
    await waitFor(() => expect(ui.count()).toBe("3"));
    expect(ui.calls).toEqual([{ replacement: null, addition: "One.", expectedRevision: "2" }]);
    await waitFor(() => expect(document.body.querySelector("[data-slot=system-prompt-diff]")).toBeNull());
  });

  test("the history button goes back from a diff", async () => {
    const ui = await open({ seed: ["One."] });
    await ui.dialog();
    fireEvent.click(ui.button("History"));
    fireEvent.click(await waitFor(() => document.body.querySelector<HTMLElement>("[data-version='1']")!));
    await ui.diff();
    fireEvent.click(ui.button("History"));
    await waitFor(() => expect(document.body.querySelector("[data-slot=system-prompt-diff]")).toBeNull());
    expect(document.body.querySelector("[data-slot=system-prompt-history]")).toBeNull();
  });
});

describe("closing with unsaved text", () => {
  const edited = async () => {
    const ui = await open();
    await ui.dialog();
    await ui.tab("Addition");
    fireEvent.click(ui.button("Edit"));
    replaceEditorText(await ui.editor("Addition"), "Unsaved.");
    await waitFor(() => ui.button("Save"));
    return ui;
  };

  test("asks first, and Keep editing keeps the text", async () => {
    const ui = await edited();
    fireEvent.click(ui.button("Close"));
    const confirm = await waitFor(() => ui.body.getByRole("alertdialog"));
    expect(within(confirm).getByText("Discard your changes?")).toBeTruthy();
    fireEvent.click(within(confirm).getByRole("button", { name: "Keep editing" }));
    // the question closes with an exit animation that happy-dom never ends, so look at the editor, not at the question
    expect(document.body.querySelector("[data-slot=system-prompt-editor] .cm-content")!.textContent).toContain("Unsaved.");
    expect(ui.button("Save").disabled).toBe(false);
  });

  test("Discard closes the dialog and saves nothing", async () => {
    const ui = await edited();
    fireEvent.click(ui.button("Close"));
    fireEvent.click(within(await waitFor(() => ui.body.getByRole("alertdialog"))).getByRole("button", { name: "Discard" }));
    await waitFor(() => expect(ui.body.queryByRole("dialog")).toBeNull());
    expect(ui.calls).toEqual([]);
  });

  test("a dialog with nothing edited closes at once", async () => {
    const ui = await open();
    await ui.dialog();
    fireEvent.click(ui.button("Close"));
    await waitFor(() => expect(ui.body.queryByRole("dialog")).toBeNull());
    expect(ui.body.queryByRole("alertdialog")).toBeNull();
  });
});
