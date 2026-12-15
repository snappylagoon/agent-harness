import { afterEach, expect, test } from "bun:test";

import CodeViewer from "@agent-harness/app/features/viewer/CodeViewer";
import { LanguageId } from "@agent-harness/app/features/viewer/Registry";

import { cleanup, fireEvent, render, releaseDom, waitFor } from "./Dom";

releaseDom();
afterEach(cleanup);

const editor = (container: HTMLElement) => container.querySelector<HTMLElement>(".cm-editor")!;
const text = (container: HTMLElement) => container.querySelector(".cm-content")!.textContent;

test("the content shows in a view that cannot be edited", () => {
  const { container } = render(<CodeViewer path="a.ts" content={"const a = 1;\n"} language={LanguageId.Typescript} />);
  expect(text(container)).toContain("const a = 1;");
  expect(container.querySelector(".cm-content")!.getAttribute("contenteditable")).toBe("false");
});

test("typing does not change the document", () => {
  const { container } = render(<CodeViewer path="a.txt" content="fixed" language={LanguageId.Plain} />);
  const content = container.querySelector<HTMLElement>(".cm-content")!;
  fireEvent.input(content, { data: "x", inputType: "insertText" });
  fireEvent.keyDown(content, { key: "x" });
  expect(text(container)).toBe("fixed");
});

test("new content replaces the document in the same view", async () => {
  const { container, rerender } = render(<CodeViewer path="a.json" content="{}" language={LanguageId.Json} />);
  const before = editor(container);
  rerender(<CodeViewer path="b.json" content={'{"a": 1}'} language={LanguageId.Json} />);
  await waitFor(() => expect(text(container)).toBe('{"a": 1}'));
  expect(editor(container)).toBe(before);
});

test("unmounting destroys the view", () => {
  const { container, unmount } = render(<CodeViewer path="a.txt" content="x" language={LanguageId.Plain} />);
  const view = editor(container);
  unmount();
  expect(view.isConnected).toBe(false);
});
