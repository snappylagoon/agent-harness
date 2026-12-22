import { afterEach, expect, test } from "bun:test";
import { act, useRef, useState } from "react";

import type { ComposerBoxHandle } from "@agent-harness/app/features/editor/Controller";
import { EditorCore } from "@agent-harness/app/features/editor/EditorCore";
import { attachmentCount } from "@agent-harness/app/features/editor/Pills";
import { composerProfile, markdownProfile, ProfileId, yamlProfile } from "@agent-harness/app/features/editor/Profiles";
import { LanguageId } from "@agent-harness/app/features/viewer/Registry";

import { cleanup, fireEvent, render, releaseDom, waitFor } from "./Dom";

releaseDom();
afterEach(cleanup);

const content = (container: HTMLElement) => container.querySelector<HTMLElement>(".cm-content")!;
const key = (container: HTMLElement, init: KeyboardEventInit & { key: string }) => fireEvent.keyDown(content(container), init);

let handle: { current: ComposerBoxHandle | null } = { current: null };
const editor = () => handle.current!.editor!;

function Host({ profile, initial = "", submits, count = 0 }: { readonly profile: ReturnType<typeof composerProfile>; readonly initial?: string; readonly submits?: string[]; readonly count?: number }) {
  const [value, setValue] = useState(initial);
  handle = useRef<ComposerBoxHandle | null>(null);
  return <EditorCore value={value} onChange={setValue} profile={profile} commands={submits === undefined ? {} : { onSubmit: () => submits.push(editor().getValue()) }} extras={[attachmentCount.of(count)]} handleRef={handle} />;
}

test.each([
  [ProfileId.Composer, composerProfile(), { language: LanguageId.Plain, wrap: true, lineNumbers: false, undoHistory: true }],
  [ProfileId.Markdown, markdownProfile({ lineNumbers: true }), { language: LanguageId.Markdown, wrap: true, lineNumbers: true, undoHistory: true }],
  [ProfileId.Yaml, yamlProfile(), { language: LanguageId.Yaml, wrap: false, lineNumbers: true, undoHistory: true }],
])("the %s profile options", (id, profile, expected) => {
  expect(profile.id).toBe(id);
  expect(profile).toMatchObject(expected);
});

test("the composer profile grows between two heights; the markdown profile leaves the height to the host", () => {
  expect(composerProfile().autosize).toEqual({ minHeight: "4rem", maxHeight: "40vh" });
  expect(markdownProfile().autosize).toBeNull();
});

test("the yaml profile mounts with the yaml language", async () => {
  render(<Host profile={yamlProfile()} initial="limits:\n  max_steps: 7\n" />);
  await waitFor(() => expect(editor().getLanguage()).toBe("yaml"));
});

test("the markdown profile mounts with the markdown language and edits text", async () => {
  render(<Host profile={markdownProfile()} initial="# title" />);
  await waitFor(() => expect(editor().getLanguage()).toBe("markdown"));
  const end = editor().getValue().length;
  act(() => editor().replaceRange(end, end, "\n\ntext"));
  expect(editor().getValue()).toBe("# title\n\ntext");
});

test("a new value replaces the document and the caret stays where it was", async () => {
  const mine: { current: ComposerBoxHandle | null } = { current: null };
  const { rerender } = render(<EditorCore value="hello world" onChange={() => {}} profile={composerProfile()} handleRef={mine} />);
  mine.current!.setSelectionRange(5, 5);
  rerender(<EditorCore value="hello, world" onChange={() => {}} profile={composerProfile()} handleRef={mine} />);
  await waitFor(() => expect(mine.current!.editor!.getValue()).toBe("hello, world"));
  expect(mine.current!.selectionStart).toBe(5);
});

test("Enter submits and Shift+Enter adds a line", () => {
  const submits: string[] = [];
  const { container } = render(<Host profile={composerProfile()} initial="hi" submits={submits} />);
  key(container, { key: "Enter", shiftKey: true });
  expect(submits).toEqual([]);
  expect(editor().getValue()).toBe("hi\n");
  key(container, { key: "Enter" });
  expect(submits).toEqual(["hi\n"]);
});

test("a token with an attachment is one pill and Backspace removes it whole", () => {
  const { container } = render(<Host profile={composerProfile()} initial="a [Image #1]" count={1} />);
  expect(container.querySelector(".cm-attachment-pill")!.textContent).toBe("Image #1");
  key(container, { key: "Backspace" });
  expect(editor().getValue()).toBe("a ");
});

test("a token no attachment stands for is plain text", () => {
  const { container } = render(<Host profile={composerProfile()} initial="a [Image #2]" count={1} />);
  expect(container.querySelector(".cm-attachment-pill")).toBeNull();
  expect(content(container).textContent).toContain("[Image #2]");
});
