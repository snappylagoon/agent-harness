import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";

import { setFlag } from "@agent-harness/app/features/settings/Flags";
import { boxKey, readBox, writeBox } from "@agent-harness/app/modules/ComposerApi";
import { setNative } from "@agent-harness/app/native/Native";
import { act } from "react";

import { cleanup, fireEvent, releaseDom, waitFor, within } from "./Dom";
import { chat, paste } from "./ComposerUi";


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

test("an image added goes into the text as a wikilink token at the caret, with its number on the thumbnail", async () => {
  const ui = await open();
  act(() => writeBox(boxKey(ui.sessionId), { draft: "look", files: [] }));
  await waitFor(() => expect(ui.content.textContent).toBe("look"));
  ui.drop(image("one.png"), image("two.png"));
  await waitFor(() => expect(draftOf(ui.sessionId)).toMatch(/^look \[Image\]\(image:[A-Za-z0-9._:-]+\) \[Image\]\(image:[A-Za-z0-9._:-]+\) $/));
  expect(filesOf(ui.sessionId)).toEqual(["one.png", "two.png"]);
  await waitFor(() => expect(ui.view.getByText("#2")).toBeTruthy());
  expect(ui.content.querySelectorAll(".cm-attachment-pill")).toHaveLength(2);
  expect(ui.content.querySelectorAll(".cm-attachment-pill")[0]?.textContent).toBe("Image #1");
  expect(ui.content.querySelectorAll(".cm-attachment-pill")[1]?.textContent).toBe("Image #2");
});

test("removing a thumbnail removes its exact wikilink token and updates the remaining pill number", async () => {
  const ui = await open();
  ui.drop(image("one.png"), image("two.png"));
  await waitFor(() => expect(ui.content.querySelectorAll(".cm-attachment-pill")).toHaveLength(2));
  const secondToken = draftOf(ui.sessionId).trim().split(" ")[1]!;
  fireEvent.click(await waitFor(() => ui.view.getByRole("button", { name: "Remove attachment one.png" })));
  await waitFor(() => expect(draftOf(ui.sessionId)).toBe(`${secondToken} `));
  expect(filesOf(ui.sessionId)).toEqual(["two.png"]);
  await waitFor(() => expect(ui.content.textContent).toContain("Image #1"));
});

test("deleting a pill by hand keeps its attachment in the draft", async () => {
  const ui = await open();
  ui.drop(image("one.png"), image("two.png"));
  await waitFor(() => expect(ui.content.querySelectorAll(".cm-attachment-pill")).toHaveLength(2));
  const firstToken = draftOf(ui.sessionId).trim().split(" ")[0]!;
  fireEvent.keyDown(ui.content, { key: "Backspace" });
  fireEvent.keyDown(ui.content, { key: "Backspace" });
  await waitFor(() => expect(draftOf(ui.sessionId)).toBe(`${firstToken} `));
  expect(filesOf(ui.sessionId)).toEqual(["one.png", "two.png"]);
});


const textFile = (name: string) => new File([name], name, { type: "text/plain" });
const picking = (files: readonly File[]) => setNative({ notify: async () => undefined, openExternal: async () => undefined, openPath: async () => false, pickFiles: async () => files });
const openAttachMenu = async (ui: Awaited<ReturnType<typeof open>>) => {
  const trigger = ui.form.getByRole("button", { name: "Add" });
  trigger.focus();
  fireEvent.click(trigger);
  const menu = await waitFor(() => within(document.body).getByRole("menu"));
  fireEvent.click(within(menu).getByRole("menuitem", { name: /^Attachments/ }));
  const sub = await waitFor(() => within(document.body).getAllByRole("menu").at(-1)!);
  fireEvent.click(within(sub).getByRole("menuitem", { name: "Attach files…" }));
};

type AddPath = { readonly name: string; readonly add: (ui: Awaited<ReturnType<typeof open>>, files: File[]) => Promise<void> | void };
const PATHS: readonly AddPath[] = [
  { name: "drop", add: (ui, files) => ui.drop(...files) },
  { name: "paste of files", add: (ui, files) => void paste(ui.content, "", files) },
  { name: "the Attach files dialog of the plus menu", add: async (ui, files) => { picking(files); await openAttachMenu(ui); } },
  {
    name: "the /attach command",
    add: (ui, files) => {
      picking(files);
      act(() => writeBox(boxKey(ui.sessionId), { draft: "/attach", files: [] }));
      fireEvent.keyDown(ui.content, { key: "Enter" });
    },
  },
];

for (const path of PATHS) {
  test(`an image from ${path.name} gets its token in the text`, async () => {
    const restore = setNative({ notify: async () => undefined, openExternal: async () => undefined, openPath: async () => false, pickFiles: async () => [] });
    try {
      const ui = await open();
      await path.add(ui, [image("shot.png")]);
      await waitFor(() => expect(filesOf(ui.sessionId)).toEqual(["shot.png"]));
      await waitFor(() => expect(draftOf(ui.sessionId)).toMatch(/\[Image\]\(image:[A-Za-z0-9._:-]+\)/));
      await waitFor(() => expect(ui.content.querySelectorAll(".cm-attachment-pill")).toHaveLength(1));
    } finally {
      restore();
    }
  });

  test(`a text file from ${path.name} gets its [notes.txt](attachment:...) wikilink pill in the text`, async () => {
    const restore = setNative({ notify: async () => undefined, openExternal: async () => undefined, openPath: async () => false, pickFiles: async () => [] });
    try {
      const ui = await open();
      await path.add(ui, [textFile("notes.txt")]);
      await waitFor(() => expect(filesOf(ui.sessionId)).toEqual(["notes.txt"]));
      await waitFor(() => expect(draftOf(ui.sessionId)).toMatch(/\[notes\.txt\]\(attachment:[A-Za-z0-9._:-]+\)/));
      await waitFor(() => expect(ui.content.querySelectorAll(".cm-attachment-pill")).toHaveLength(1));
      expect(ui.content.querySelector(".cm-attachment-pill")?.textContent).toBe("notes.txt");
    } finally {
      restore();
    }
  });
}

test("a pasted image goes in at the caret, in the middle of the text", async () => {
  const ui = await open();
  act(() => writeBox(boxKey(ui.sessionId), { draft: "ab cd", files: [] }));
  await waitFor(() => expect(ui.content.textContent).toBe("ab cd"));
  const view = (ui.content as unknown as { cmTile?: { view: { dispatch(spec: unknown): void } }; cmView?: { view: { dispatch(spec: unknown): void } } });
  act(() => (view.cmTile ?? view.cmView)!.view.dispatch({ selection: { anchor: 2 } }));
  paste(ui.content, "", [image("one.png")]);
  await waitFor(() => expect(draftOf(ui.sessionId)).toMatch(/^ab \[Image\]\(image:[A-Za-z0-9._:-]+\) cd$/));
});

test("the default textarea box has no token: the image is only a thumbnail", async () => {
  setFlag("composerCodemirror", false);
  const ui = await chat(false);
  fireEvent.drop(ui.box, { dataTransfer: { files: [image("one.png")] } });
  await waitFor(() => expect(filesOf(ui.sessionId)).toEqual(["one.png"]));
  expect(draftOf(ui.sessionId)).toBe("");
});
