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

const options = () => within(body().getByRole("listbox", { name: "Skills" })).getAllByRole("option");
const nameOf = (option: HTMLElement) => option.querySelector("span.font-mono")!.textContent!;

for (const editor of EDITORS) {
  test(`${editor.name}: a slash in the middle of the text opens the skills, Enter picks one and the rest stays`, async () => {
    const ui = await typed(editor, "hello /world", 7);
    await waitFor(() => expect(options().length).toBeGreaterThan(0), { timeout: 3000 });
    const name = nameOf(options()[0]!);
    ui.key("Enter");
    await waitFor(() => expect(ui.text()).toBe(`hello ${name} world`));
    expect(ui.caret()).toBe(`hello ${name} `.length);
    expect((await ui.client.turns.list({ sessionId: ui.sessionId })).items).toHaveLength(0); // Enter picked: it did not send
    expect(draftOf(ui.sessionId)).toBe(`hello ${name} world`);
  });

  test(`${editor.name}: Escape closes the menu and keeps the text`, async () => {
    const ui = await typed(editor, "hello /world", 7);
    await waitFor(() => expect(options().length).toBeGreaterThan(0), { timeout: 3000 });
    ui.key("Escape");
    await waitFor(() => expect(body().queryByRole("listbox", { name: "Skills" })).toBeNull());
    expect(ui.text()).toBe("hello /world");
  });
}

for (const editor of EDITORS) {
  test(`${editor.name}: the caret leaving the token closes the menu`, async () => {
    const ui = await typed(editor, "hello /world", 7);
    await waitFor(() => expect(options().length).toBeGreaterThan(0), { timeout: 3000 });
    ui.moveCaret(2);
    await waitFor(() => expect(body().queryByRole("listbox", { name: "Skills" })).toBeNull());
    expect(ui.text()).toBe("hello /world");
  });
}

test("a URL does not open the menu", async () => {
  const ui = await typed(EDITORS[0]!, "see https://x/skills:a", 22);
  await new Promise((resolve) => setTimeout(resolve, 150));
  expect(body().queryByRole("listbox", { name: "Skills" })).toBeNull();
  expect(ui.text()).toBe("see https://x/skills:a");
});
