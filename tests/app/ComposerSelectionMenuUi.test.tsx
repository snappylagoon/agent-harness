import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import axe from "axe-core";
import { act } from "react";

import { resetFlags, setFlag } from "@agent-harness/app/features/settings/Flags";
import { boxKey, readBox, writeBox } from "@agent-harness/app/modules/ComposerApi";

import { cleanup, fireEvent, releaseDom, waitFor, waitUntilGone, within } from "./Dom";
import { chat, type } from "./ComposerUi";


releaseDom();

const FOCUS_GUARD = "data-base-ui-focus-guard";

async function runAxe(root: Element): Promise<string[]> {
  const results = await axe.run(root, { runOnly: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"], rules: { "color-contrast": { enabled: false } } });
  return results.violations
    .map((violation) => ({ ...violation, nodes: violation.nodes.filter((node) => !node.html.includes(FOCUS_GUARD)) }))
    .filter((violation) => violation.nodes.length > 0)
    .map((violation) => `${violation.id}: ${violation.nodes.map((node) => node.target.join(" ")).join(" | ")}`);
}

let clipboardText = "";
let originalClipboard: Clipboard | undefined;

beforeEach(() => {
  clipboardText = "";
  originalClipboard = navigator.clipboard;
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: {
      writeText: async (text: string) => {
        clipboardText = text;
      },
      readText: async () => clipboardText,
    },
  });
});

afterEach(() => {
  cleanup();
  resetFlags();
  window.localStorage.clear();
  if (originalClipboard !== undefined) {
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: originalClipboard });
  }
});

const openContextMenu = async (target: HTMLElement) => {
  const notCancelled = fireEvent.contextMenu(target, { clientX: 80, clientY: 120 });
  expect(notCancelled).toBe(false);
  return await waitFor(() => within(document.body).getByRole("menu", { name: "Message actions" }));
};

describe("composer right-click selection menu (textarea fallback)", () => {
  beforeEach(() => setFlag("composerCodemirror", false));

  test("with no selection, Create from selection, Cut and Copy are disabled; Select all selects the draft", async () => {
    const ui = await chat(false);
    type(ui.box, "Check the failing tests first.");
    ui.box.setSelectionRange(5, 5);
    const menu = await openContextMenu(ui.box);
    expect(within(menu).getByRole("menuitem", { name: /^Cut/ }).getAttribute("aria-disabled")).toBe("true");
    expect(within(menu).getByRole("menuitem", { name: /^Copy/ }).getAttribute("aria-disabled")).toBe("true");
    expect(within(menu).getByRole("menuitem", { name: /^Create from selection/ }).getAttribute("aria-disabled")).toBe("true");

    fireEvent.click(within(menu).getByRole("menuitem", { name: /^Select all/ }));
    await waitFor(() => expect([ui.box.selectionStart, ui.box.selectionEnd]).toEqual([0, 30]));
  });

  test("Copy, Cut and Paste act on the snapshotted selection range", async () => {
    const ui = await chat(false);
    type(ui.box, "Hello world!");
    ui.box.setSelectionRange(6, 11);

    let menu = await openContextMenu(ui.box);
    fireEvent.click(within(menu).getByRole("menuitem", { name: /^Copy/ }));
    await waitFor(() => expect(clipboardText).toBe("world"));
    expect(ui.box.value).toBe("Hello world!");

    ui.box.setSelectionRange(6, 11);
    menu = await openContextMenu(ui.box);
    fireEvent.click(within(menu).getByRole("menuitem", { name: /^Cut/ }));
    await waitFor(() => expect(ui.box.value).toBe("Hello !"));
    expect(clipboardText).toBe("world");

    ui.box.setSelectionRange(6, 6);
    menu = await openContextMenu(ui.box);
    fireEvent.click(within(menu).getByRole("menuitem", { name: /^Paste/ }));
    await waitFor(() => expect(ui.box.value).toBe("Hello world!"));
  });

  test("Create from selection -> Prompt opens New prompt pre-filled with selection, saves it, keeps draft and makes !name available", async () => {
    const ui = await chat(false);
    const fullDraft = "Before: List the files you changed, then verify edge cases. After.";
    const selectedText = "List the files you changed, then verify edge cases.";
    type(ui.box, fullDraft);
    const start = fullDraft.indexOf(selectedText);
    ui.box.setSelectionRange(start, start + selectedText.length);

    const menu = await openContextMenu(ui.box);
    expect(await runAxe(document.body)).toEqual([]);
    fireEvent.click(within(menu).getByRole("menuitem", { name: /^Create from selection/ }));
    const sub = await waitFor(() => within(document.body).getAllByRole("menu").at(-1)!);
    fireEvent.click(within(sub).getByRole("menuitem", { name: "Prompt" }));

    const dialog = await waitFor(() => within(document.body).getByRole("dialog", { name: "New prompt" }));
    expect((within(dialog).getByLabelText("Text") as HTMLTextAreaElement).value).toBe(selectedText);
    fireEvent.change(within(dialog).getByLabelText("Name"), { target: { value: "verify-edges" } });
    fireEvent.change(within(dialog).getByLabelText("Description"), { target: { value: "Verify changed files and edge cases" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save prompt" }));
    await waitUntilGone(() => within(document.body).queryByRole("dialog", { name: "New prompt" }));

    expect(ui.box.value).toBe(fullDraft);
    const prompts = (await ui.client.userPrompts.list({ sessionId: ui.sessionId })).items;
    expect(prompts.find((prompt) => prompt.name === "verify-edges")).toMatchObject({
      name: "verify-edges",
      description: "Verify changed files and edge cases",
      origin: "user",
    });

    type(ui.box, "!verify");
    ui.box.setSelectionRange(7, 7);
    fireEvent.select(ui.box);
    await waitFor(() => within(document.body).getByRole("option", { name: /verify-edges/ }));
  });

  test("Create from selection -> Skill validates name/description, saves via skills.put and makes $name available", async () => {
    const ui = await chat(false);
    const saveSpy = spyOn(ui.client.skills, "put");
    const selectedText = "Always run scoped unit tests before running the full suite.";
    type(ui.box, `Note: ${selectedText}`);
    ui.box.setSelectionRange(6, 6 + selectedText.length);

    const menu = await openContextMenu(ui.box);
    fireEvent.click(within(menu).getByRole("menuitem", { name: /^Create from selection/ }));
    const sub = await waitFor(() => within(document.body).getAllByRole("menu").at(-1)!);
    fireEvent.click(within(sub).getByRole("menuitem", { name: "Skill" }));

    const dialog = await waitFor(() => within(document.body).getByRole("dialog", { name: "New skill" }));
    expect(await runAxe(dialog)).toEqual([]);
    expect((within(dialog).getByLabelText("Instructions") as HTMLTextAreaElement).value).toBe(selectedText);
    expect((within(dialog).getByRole("button", { name: "Save skill" }) as HTMLButtonElement).disabled).toBe(true);

    fireEvent.change(within(dialog).getByLabelText("Name"), { target: { value: "Bad_Name" } });
    fireEvent.change(within(dialog).getByLabelText("Description"), { target: { value: "Scoped test workflow" } });
    await waitFor(() => expect(within(dialog).getByRole("alert", { name: "Problems in the skill" }).textContent).toContain("lowercase words joined by single hyphens"));
    expect((within(dialog).getByRole("button", { name: "Save skill" }) as HTMLButtonElement).disabled).toBe(true);

    fireEvent.change(within(dialog).getByLabelText("Name"), { target: { value: "scoped-tests" } });
    await waitFor(() => expect((within(dialog).getByRole("button", { name: "Save skill" }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(within(dialog).getByRole("button", { name: "Save skill" }));
    await waitUntilGone(() => within(document.body).queryByRole("dialog", { name: "New skill" }));

    expect(saveSpy).toHaveBeenCalledTimes(1);
    expect(saveSpy.mock.calls[0]?.[0]).toMatchObject({
      name: "scoped-tests",
      files: {},
    });
    expect(saveSpy.mock.calls[0]?.[0].skillMd).toContain("name: scoped-tests");
    expect(saveSpy.mock.calls[0]?.[0].skillMd).toContain(selectedText);

    const skills = (await ui.client.skills.list({})).items;
    expect(skills.find((skill) => skill.name === "scoped-tests")).toMatchObject({
      name: "scoped-tests",
      description: "Scoped test workflow",
      origin: "user",
      editable: true,
    });

    type(ui.box, "/s:scoped");
    ui.box.setSelectionRange(9, 9);
    fireEvent.select(ui.box);
    await waitFor(() => within(document.body).getByRole("option", { name: /scoped-tests/ }));
  });
});

describe("composer right-click selection menu (CodeMirror editor)", () => {
  beforeEach(() => setFlag("composerCodemirror", true));

  test("selecting text in CodeMirror and right-clicking creates a Prompt or cuts/undoes cleanly", async () => {
    const ui = await chat(false);
    const content = await waitFor(() => {
      const found = ui.view.container.querySelector<HTMLElement>(".cm-content");
      if (found === null) throw new Error("CodeMirror still loading");
      return found;
    });
    const fullText = "Prefix: Summarize root cause and fix in 3 bullets.";
    const selectedText = "Summarize root cause and fix in 3 bullets.";
    act(() => writeBox(boxKey(ui.sessionId), { draft: fullText, files: [] }));
    await waitFor(() => expect(content.textContent).toBe(fullText));

    const cmHost = content as unknown as { cmTile?: { view: { dispatch(spec: unknown): void } }; cmView?: { view: { dispatch(spec: unknown): void } } };
    const cmView = (cmHost.cmTile ?? cmHost.cmView)!.view;
    const from = fullText.indexOf(selectedText);
    const selectInCm = (start: number, end: number) => {
      try {
        cmView.dispatch({ selection: { anchor: start, head: end } });
      } catch {
        // Happy-DOM synchronously fires `selectionchange` during DOM Selection.extend(), triggering a re-entrant CM flush that can safely be ignored.
      }
    };
    selectInCm(from, from + selectedText.length);

    const menu = await openContextMenu(content);
    fireEvent.click(within(menu).getByRole("menuitem", { name: /^Create from selection/ }));
    const sub = await waitFor(() => within(document.body).getAllByRole("menu").at(-1)!);
    fireEvent.click(within(sub).getByRole("menuitem", { name: "Prompt" }));

    const dialog = await waitFor(() => within(document.body).getByRole("dialog", { name: "New prompt" }));
    expect((within(dialog).getByLabelText("Text") as HTMLTextAreaElement).value).toBe(selectedText);
    fireEvent.change(within(dialog).getByLabelText("Name"), { target: { value: "root-cause-summary" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save prompt" }));
    await waitUntilGone(() => within(document.body).queryByRole("dialog", { name: "New prompt" }));

    expect(readBox(boxKey(ui.sessionId)).draft).toBe(fullText);
    expect((await ui.client.userPrompts.list({ sessionId: ui.sessionId })).items.some((prompt) => prompt.name === "root-cause-summary")).toBe(true);

    // Cut & Undo in CodeMirror via the context menu
    selectInCm(0, 8);
    const cutMenu = await openContextMenu(content);
    fireEvent.click(within(cutMenu).getByRole("menuitem", { name: /^Cut/ }));
    await waitFor(() => expect(readBox(boxKey(ui.sessionId)).draft).toBe(selectedText));
    expect(clipboardText).toBe("Prefix: ");

    const undoMenu = await openContextMenu(content);
    fireEvent.click(within(undoMenu).getByRole("menuitem", { name: /^Undo/ }));
    await waitFor(() => expect(readBox(boxKey(ui.sessionId)).draft).toBe(fullText));
  });
});
