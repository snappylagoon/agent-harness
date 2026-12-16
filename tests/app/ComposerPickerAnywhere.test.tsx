import { afterEach, beforeAll, beforeEach, expect, setDefaultTimeout, spyOn, test } from "bun:test";

// Dom.ts installs happy-dom: it must be evaluated before React DOM and Base UI load.
import { cleanup, fireEvent, releaseDom, waitFor, within } from "./Dom";

import { body, chat } from "./ComposerUi";
import { setFlag } from "@agent-harness/app/features/settings/Flags";
import { resetPluginState } from "@agent-harness/app/lib/PluginState";
import { resetLayouts } from "@agent-harness/app/features/layout/LayoutStore";
import { boxKey, readBox } from "@agent-harness/app/modules/ComposerApi";
import { act } from "react";


// The pickers open for a trigger anywhere in the text, in both message boxes: the textarea and the CodeMirror box.

releaseDom();
setDefaultTimeout(30_000);
// a cold start transpiles the lazy chunks (the picker, the CodeMirror box and the chat screen): more than the 5 s of a hook
beforeAll(async () => {
  await Promise.all([
    ...["chat/ChatScreen", "sessions/NewSessionScreen", "sessions/SessionsScreen", "settings/SettingsScreen"].map((screen) => import(`@agent-harness/app/screens/${screen}`)),
    import("@agent-harness/app/features/chat/ComposerContextMenuPicker"),
    import("@agent-harness/app/features/chat/ComposerCodeMirror"),
    import("@agent-harness/app/features/chat/PlusLists"),
    import("@agent-harness/app/features/chat/RunDialogs"),
    import("@agent-harness/app/features/layout/DockviewView"),
  ]);
}, 60_000);
beforeEach(() => {
  window.location.hash = "";
  resetPluginState();
  resetLayouts();
  spyOn(URL, "createObjectURL").mockImplementation(() => "blob:t");
  spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  setFlag("composerCodemirror", false);
});

const draftOf = (sessionId: string) => readBox(boxKey(sessionId)).draft;

type CmView = {
  readonly state: { readonly doc: { readonly length: number; toString(): string }; readonly selection: { readonly main: { readonly head: number } } };
  dispatch(spec: unknown): void;
};

/** The view hangs on the content element as `cmTile` (this CodeMirror) or `cmView` (older ones). */
const viewOf = (content: HTMLElement): CmView => {
  const hung = content as unknown as { cmTile?: { view: CmView }; cmView?: { view: CmView } };
  return (hung.cmTile ?? hung.cmView)!.view;
};

type Editor = { readonly name: string; readonly flag: boolean };
const EDITORS: readonly Editor[] = [
  { name: "textarea", flag: false },
  { name: "CodeMirror", flag: true },
];

/** The box with `text` in it and the caret at `caret`, typed as a person types it (the last typed character is the one before the caret). */
async function typed(editor: Editor, text: string, caret: number) {
  setFlag("composerCodemirror", editor.flag);
  const ui = await chat(false);
  if (editor.flag) {
    const content = await waitFor(() => {
      const found = ui.view.container.querySelector<HTMLElement>(".cm-content");
      if (found === null) throw new Error("the editor is still loading");
      return found;
    });
    // the editor view hangs on its content element (CodeMirror keeps it there); the tests have no direct import of it
    const view = viewOf(content);
    act(() => view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text }, selection: { anchor: caret }, userEvent: "input.type" }));
    return { ...ui, key: (name: string) => fireEvent.keyDown(content, { key: name }), moveCaret: (to: number) => act(() => view.dispatch({ selection: { anchor: to } })), caret: () => view.state.selection.main.head, text: () => view.state.doc.toString() };
  }
  const area = ui.box;
  act(() => {
    fireEvent.change(area, { target: { value: text, selectionStart: caret, selectionEnd: caret } });
  });
  return { ...ui, key: (name: string) => fireEvent.keyDown(area, { key: name }), moveCaret: (to: number) => act(() => { area.setSelectionRange(to, to); fireEvent.select(area); }), caret: () => area.selectionStart, text: () => area.value };
}

const list = (name: "Commands" | "Skills") => body().getByRole("listbox", { name });
const options = (name: "Commands" | "Skills" = "Commands") => within(list(name)).getAllByRole("option");
const nameOf = (option: HTMLElement) => option.querySelector("span.font-mono")!.textContent!;
/** The heading labels of the open list, and how many rows each section holds. */
const sections = (name: "Commands" | "Skills") =>
  [...list(name).querySelectorAll("[cmdk-group]")].map((group) => [group.querySelector("[cmdk-group-heading]")?.textContent, group.querySelectorAll("[cmdk-item]").length] as const);

for (const editor of EDITORS) {
  test(`${editor.name}: a slash in the middle of the text lists the commands and the skills, each under its heading`, async () => {
    await typed(editor, "asd /", 5);
    await waitFor(() => expect(options().length).toBeGreaterThan(0), { timeout: 3000 });
    const found = sections("Commands");
    expect(found.map(([heading]) => heading)).toEqual(["Commands", "Skills"]);
    expect(found.every(([, count]) => count > 0)).toBe(true);
  });

  test(`${editor.name}: a dollar lists the skills only, under one heading`, async () => {
    await typed(editor, "asd $r", 6);
    await waitFor(() => expect(options("Skills").length).toBeGreaterThan(0), { timeout: 3000 });
    expect(sections("Skills").map(([heading]) => heading)).toEqual(["Skills"]);
  });

  test(`${editor.name}: a skill picked from a slash in the middle is inserted, Enter does not send, the rest stays`, async () => {
    const ui = await typed(editor, "hello /release-notes world", 20);
    await waitFor(() => expect(options().some((option) => nameOf(option) === "$release-notes")).toBe(true), { timeout: 3000 });
    const at = options().findIndex((option) => nameOf(option) === "$release-notes");
    for (let step = 0; step < at; step += 1) ui.key("ArrowDown");
    ui.key("Enter");
    await waitFor(() => expect(ui.text()).toBe("hello $release-notes world"));
    expect(ui.caret()).toBe("hello $release-notes".length);
    expect((await ui.client.turns.list({ sessionId: ui.sessionId })).items).toHaveLength(0);
    expect(draftOf(ui.sessionId)).toBe("hello $release-notes world");
  });

  test(`${editor.name}: a command picked from a slash in the middle runs at once and only its token goes`, async () => {
    const ui = await typed(editor, "asd /pwd more", 8);
    await waitFor(() => expect(nameOf(options()[0]!)).toBe("/pwd"), { timeout: 3000 });
    ui.key("Enter");
    await waitFor(() => body().getByText(new RegExp(`Agent Harness/${ui.sessionId}`)));
    expect(ui.text()).toBe("asd more");
    expect(ui.caret()).toBe(4);
    expect(draftOf(ui.sessionId)).toBe("asd more");
    expect((await ui.client.turns.list({ sessionId: ui.sessionId })).items).toHaveLength(0);
  });

  test(`${editor.name}: a command that needs arguments, picked in the middle, leads the text and takes the rest`, async () => {
    const ui = await typed(editor, "asd /label", 10);
    await waitFor(() => expect(nameOf(options()[0]!)).toBe("/label"), { timeout: 3000 });
    ui.key("Enter");
    await waitFor(() => expect(ui.text()).toBe("/label asd "));
    expect(ui.caret()).toBe("/label ".length);
  });

  test(`${editor.name}: Escape closes the menu and keeps the text`, async () => {
    const ui = await typed(editor, "hello /world", 7);
    await waitFor(() => expect(options().length).toBeGreaterThan(0), { timeout: 3000 });
    ui.key("Escape");
    await waitFor(() => expect(body().queryByRole("listbox", { name: "Commands" })).toBeNull());
    expect(ui.text()).toBe("hello /world");
  });
}

for (const editor of EDITORS) {
  test(`${editor.name}: the caret leaving the token closes the menu`, async () => {
    const ui = await typed(editor, "hello /world", 7);
    await waitFor(() => expect(options().length).toBeGreaterThan(0), { timeout: 3000 });
    ui.moveCaret(2);
    await waitFor(() => expect(body().queryByRole("listbox", { name: "Commands" })).toBeNull());
    expect(ui.text()).toBe("hello /world");
  });
}

test("a URL does not open the menu", async () => {
  const ui = await typed(EDITORS[0]!, "see https://x/skills:a", 22);
  await new Promise((resolve) => setTimeout(resolve, 150));
  expect(body().queryByRole("listbox")).toBeNull();
  expect(ui.text()).toBe("see https://x/skills:a");
});
