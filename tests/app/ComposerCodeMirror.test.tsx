import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";

import { setFlag } from "@agent-harness/app/features/settings/Flags";
import { boxKey, readBox, writeBox } from "@agent-harness/app/modules/ComposerApi";
import { act } from "react";

import { cleanup, fireEvent, releaseDom, waitFor } from "./Dom";
import { chat } from "./ComposerUi";

// The composer with the CodeMirror message box (the `composerCodemirror` flag): the keys and the attachment pills with their thumbnails.

releaseDom();
let created = 0;
let urls: ReturnType<typeof spyOn>;
beforeEach(() => {
  setFlag("composerCodemirror", true);
  urls = spyOn(URL, "createObjectURL").mockImplementation(() => `blob:t${++created}`);
  spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  setFlag("composerCodemirror", false);
  urls.mockRestore();
});

const image = (name: string) => new File([name], name, { type: "image/png" });
const draftOf = (sessionId: string) => readBox(boxKey(sessionId)).draft;
const filesOf = (sessionId: string) => readBox(boxKey(sessionId)).files.map((file) => file.name);

async function open() {
  const ui = await chat(false);
  const box = await waitFor(() => {
    const found = ui.view.container.querySelector<HTMLElement>(".cm-content");
    if (found === null) throw new Error("the editor is still loading");
    return found;
  });
  const drop = (...files: File[]) => fireEvent.drop(box, { dataTransfer: { files } });
  return { ...ui, content: box, drop };
}

test("the box is a textbox with the textarea's name, and Enter sends", async () => {
  const ui = await open();
  expect(ui.content.getAttribute("role")).toBe("textbox");
  expect(ui.content.getAttribute("aria-multiline")).toBe("true");
  expect(ui.content.getAttribute("aria-label")).toBe("Message");
  act(() => writeBox(boxKey(ui.sessionId), { draft: "hello", files: [] }));
  await waitFor(() => expect(ui.content.textContent).toBe("hello"));
  fireEvent.keyDown(ui.content, { key: "Enter" });
  await waitFor(() => ui.view.getByText("You said: hello"), { timeout: 3000 });
  expect(draftOf(ui.sessionId)).toBe("");
});

test("Shift+Enter is a new line and does not send", async () => {
  const ui = await open();
  act(() => writeBox(boxKey(ui.sessionId), { draft: "draft", files: [] }));
  await waitFor(() => expect(ui.content.textContent).toBe("draft"));
  fireEvent.keyDown(ui.content, { key: "Enter", shiftKey: true });
  await waitFor(() => expect(draftOf(ui.sessionId)).toBe("draft\n"));
});

test("an image added goes into the text as a token at the caret, with its number on the thumbnail", async () => {
  const ui = await open();
  act(() => writeBox(boxKey(ui.sessionId), { draft: "look", files: [] }));
  await waitFor(() => expect(ui.content.textContent).toBe("look"));
  ui.drop(image("one.png"), image("two.png"));
  await waitFor(() => expect(draftOf(ui.sessionId)).toBe("look [Image #1] [Image #2] "));
  expect(filesOf(ui.sessionId)).toEqual(["one.png", "two.png"]);
  await waitFor(() => expect(ui.view.getByText("#2")).toBeTruthy());
  expect(ui.content.querySelectorAll(".cm-attachment-pill")).toHaveLength(2);
});

test("removing a thumbnail removes its token and renumbers the others", async () => {
  const ui = await open();
  ui.drop(image("one.png"), image("two.png"));
  await waitFor(() => expect(draftOf(ui.sessionId)).toBe("[Image #1] [Image #2] "));
  fireEvent.click(await waitFor(() => ui.view.getByRole("button", { name: "Remove attachment one.png" })));
  await waitFor(() => expect(draftOf(ui.sessionId)).toBe("[Image #1] "));
  expect(filesOf(ui.sessionId)).toEqual(["two.png"]);
  await waitFor(() => expect(ui.content.textContent).toContain("Image #1"));
});

test("deleting a pill by hand removes its attachment", async () => {
  const ui = await open();
  ui.drop(image("one.png"), image("two.png"));
  await waitFor(() => expect(draftOf(ui.sessionId)).toBe("[Image #1] [Image #2] "));
  // the caret is at the end: the first Backspace removes the space, the second removes the pill of #2 in one step
  fireEvent.keyDown(ui.content, { key: "Backspace" });
  fireEvent.keyDown(ui.content, { key: "Backspace" });
  await waitFor(() => expect(filesOf(ui.sessionId)).toEqual(["one.png"]));
  expect(draftOf(ui.sessionId)).toBe("[Image #1] ");
});
