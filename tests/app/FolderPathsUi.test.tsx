import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { cleanup, fireEvent, releaseDom, render, waitFor, waitUntilGone, within } from "./Dom";
import { chat, paste, type } from "./ComposerUi";

import { App } from "@agent-harness/app/App";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { QuestionKind, PathKind, questionAskOf } from "@agent-harness/app/features/chat/ComposerContextMenuAsk";
import type { QuestionAsk, Reply } from "@agent-harness/app/features/chat/ComposerContextMenuAsk";
import { ComposerContextMenuQuestion } from "@agent-harness/app/features/chat/ComposerContextMenuQuestion";
import { setNative } from "@agent-harness/app/native/Native";
import type { PickPathOptions } from "@agent-harness/app/native/Native";


releaseDom();
beforeEach(() => {
  window.location.hash = "";
});
afterEach(() => cleanup());

const DOWNLOADS = String.raw`C:\Users\U005345\Downloads`;
const PICTURES = String.raw`C:\Users\U005345\Pictures`;
const REPO = String.raw`C:\Work\agent-harness`;
const SENTENCE = `please identify all of the pictures in this folder "${DOWNLOADS}" and move them into the images folder "${PICTURES}"`;
const listed = async (ui: Awaited<ReturnType<typeof chat>>): Promise<string[]> => (await ui.client.session.folders.list({ sessionId: ui.sessionId })).items.map((folder) => folder.path);
const library = async (ui: Awaited<ReturnType<typeof chat>>): Promise<string[]> => (await ui.client.workspace.folders.list({})).items.map((folder) => folder.path);

const suggestionNotice = (container: HTMLElement): Promise<HTMLElement> => waitFor(() => { const found = container.querySelector<HTMLElement>("[data-slot=chat-composer-context-menu] [data-slot=folder-suggestion]"); if (found === null) throw new Error("no folder suggestion yet"); return found; });

const addedNotice = (container: HTMLElement): Promise<HTMLElement> =>
  waitFor(() => {
    const found = container.querySelector<HTMLElement>("[data-slot=folder-added]");
    if (found === null) throw new Error("no folder notice yet");
    return found;
  });

describe("a folder path pasted into the composer", () => {
  test("a chat: both folders of the sentence are given, each named with an Undo", async () => {
    const ui = await chat(false);
    paste(ui.box, SENTENCE);
    const suggestions = await waitFor(() => { const found = ui.view.container.querySelectorAll("[data-slot=folder-suggestion]"); expect(found.length).toBe(2); return found; });
    expect(await listed(ui)).not.toContain(DOWNLOADS);
    expect(await library(ui)).not.toContain(DOWNLOADS);
    for (const suggestion of suggestions) fireEvent.click(within(suggestion as HTMLElement).getByRole("button", { name: "Add folder" }));
    const notices = await waitFor(() => {
      const found = ui.view.container.querySelectorAll("[data-slot=folder-added]");
      expect(found.length).toBe(2);
      return found;
    });
    expect(notices[0]!.textContent).toContain("Downloads");
    expect(notices[1]!.textContent).toContain("Pictures");
    expect(await listed(ui)).toEqual(expect.arrayContaining([DOWNLOADS, PICTURES]));
    expect(await library(ui)).not.toContain(DOWNLOADS);
  });

  test("Undo takes the folder back out and the notice goes", async () => {
    const ui = await chat(false);
    paste(ui.box, `in "${DOWNLOADS}"`);
    const suggestion = await suggestionNotice(ui.view.container);
    fireEvent.click(within(suggestion as HTMLElement).getByRole("button", { name: "Add folder" }));
    const notice = await addedNotice(ui.view.container);
    fireEvent.click(within(notice).getByRole("button", { name: "Undo" }));
    await waitUntilGone(() => ui.view.container.querySelector("[data-slot=folder-added]"));
    expect(await listed(ui)).not.toContain(DOWNLOADS);
  });

  test("the close button hides the notice and keeps the folder", async () => {
    const ui = await chat(false);
    paste(ui.box, `in "${DOWNLOADS}"`);
    const suggestion = await suggestionNotice(ui.view.container);
    fireEvent.click(within(suggestion as HTMLElement).getByRole("button", { name: "Add folder" }));
    const notice = await addedNotice(ui.view.container);
    fireEvent.click(within(notice).getByRole("button", { name: /^Dismiss/ }));
    await waitUntilGone(() => ui.view.container.querySelector("[data-slot=folder-added]"));
    expect(await listed(ui)).toContain(DOWNLOADS);
  });

  test("typed and sent paths stay suggestions until consent", async () => {
    const ui = await chat(false);
    type(ui.box, `Please inspect "${DOWNLOADS}"`);
    const suggestion = await suggestionNotice(ui.view.container);
    expect(suggestion.textContent).toContain(DOWNLOADS);
    expect(await listed(ui)).not.toContain(DOWNLOADS);
    fireEvent.click(ui.form.getByRole("button", { name: "Send" }));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(await listed(ui)).not.toContain(DOWNLOADS);
  });

  test("text with no folder path gives nothing", async () => {
    const ui = await chat(false);
    const before = await listed(ui);
    paste(ui.box, "hello, see https://example.com/a and Downloads\\x");
    type(ui.box, "hello");
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(ui.view.container.querySelector("[data-slot=folder-added]")).toBeNull();
    expect(await listed(ui)).toEqual(before);
  });

  test("in a project the folder becomes a repo of the project", async () => {
    const demo = createDemoBackend({ validate: true });
    const project = await demo.client.projects.create({ name: "Shop" });
    window.location.hash = `#/projects/${project.id}/new`;
    const view = render(<App connection={{ mode: "demo", client: demo.client, label: "Demo", dispose: () => demo.client.close() }} />);
    const box = await waitFor(() => view.getByLabelText("Message") as HTMLTextAreaElement, { timeout: 5000 });
    const repos = demo.client.projects.repos;
    const inspect = repos.inspect.bind(repos);
    Object.assign(repos, { inspect: (input: Parameters<typeof inspect>[0]) => inspect({ ...input, path: REPO }) });
    paste(box, String.raw`in "C:/Work/old folder/../agent-harness"`);
    const suggestion = await suggestionNotice(view.container);
    expect(suggestion.textContent).toContain("agent-harness");
    expect(suggestion.textContent).toContain(REPO);
    expect((await demo.client.projects.repos.list({ projectId: project.id })).items).toHaveLength(0);
    fireEvent.click(within(suggestion as HTMLElement).getByRole("button", { name: "Add repository" }));
    await waitFor(() => expect(view.container.querySelector("[data-slot=folder-added]" )?.textContent).toContain("project"));
    expect((await demo.client.projects.repos.list({ projectId: project.id })).items.map((repo) => repo.path)).toContain(REPO);
    fireEvent.click(within(await addedNotice(view.container)).getByRole("button", { name: "Undo" }));
    await waitUntilGone(() => view.container.querySelector("[data-slot=folder-added]"));
    expect((await repos.list({ projectId: project.id })).items).toHaveLength(0);
    expect(await demo.client.workspace.folders.list({}).then((list) => list.items.map((folder) => folder.path))).not.toContain(DOWNLOADS);
  });
});

describe("the question pages", () => {
  const two = questionAskOf(
    { askId: "ask:p1", callId: "c1", turnId: "t1" },
    { questions: [{ id: "a", title: "First?", options: [{ id: "x", title: "X" }] }, { id: "b", title: "Second?", options: [{ id: "y", title: "Y" }] }] },
  );

  test("one question per page, Next until the last, then Send answers", async () => {
    const answers: (readonly Reply[])[] = [];
    const view = render(<ComposerContextMenuQuestion ask={two} onAnswer={async (replies) => void answers.push(replies)} />);
    expect(view.queryByText("Second?")).toBeNull();
    expect((view.getByRole("button", { name: "Next" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(view.getByRole("radio", { name: "X" }));
    fireEvent.click(view.getByRole("button", { name: "Next" }));
    expect(view.queryByText("First?")).toBeNull();
    fireEvent.click(view.getByRole("radio", { name: "Y" }));
    fireEvent.click(view.getByRole("button", { name: "Previous question" }));
    expect(view.getByText("First?")).toBeTruthy();
    fireEvent.click(view.getByRole("button", { name: "Next question" }));
    fireEvent.click(view.getByRole("button", { name: "Send answers" }));
    await waitFor(() => expect(answers).toEqual([[{ questionId: "a", chosen: ["x"] }, { questionId: "b", chosen: ["y"] }]]));
    view.unmount();
  });
});

describe("the path question", () => {
  const ask = (kind: PathKind): QuestionAsk =>
    questionAskOf(
      { askId: "ask:u1", callId: "c1", turnId: "t1" },
      { title: "Where?", questions: [{ id: "images", title: "Which is the images folder?", kind: QuestionKind.Path, params: { kind, title: "Choose the images folder", default_path: String.raw`C:\Users` } }] },
    );

  function open(question: QuestionAsk, picker?: (options: PickPathOptions) => Promise<string | null>) {
    const answers: (readonly Reply[])[] = [];
    const folders: string[] = [];
    const restore = setNative({ notify: async () => undefined, openExternal: async () => undefined, openPath: async () => false, pickFiles: async () => [], ...(picker === undefined ? {} : { pickPath: picker }) });
    const view = render(<ComposerContextMenuQuestion ask={question} onAnswer={async (replies) => void answers.push(replies)} onFolderChosen={async (path) => void folders.push(path)} />);
    return { view, answers, folders, restore };
  }

  test("the button opens the picker with the model's title and start, and the chosen folder is the answer and is given", async () => {
    const seen: PickPathOptions[] = [];
    const { view, answers, folders, restore } = open(ask(PathKind.Folder), async (options) => (seen.push(options), PICTURES));
    fireEvent.click(view.getByRole("button", { name: "Choose folder…" }));
    await waitFor(() => expect((view.getByLabelText(/Path of the folder/) as HTMLInputElement).value).toBe(PICTURES));
    expect(seen).toEqual([{ kind: "folder", title: "Choose the images folder", defaultPath: String.raw`C:\Users` }]);
    fireEvent.click(view.getByRole("button", { name: "Send answers" }));
    await waitFor(() => expect(answers).toEqual([[{ questionId: "images", chosen: [], custom: PICTURES }]]));
    expect(folders).toContain(PICTURES);
    restore();
  });

  test("a file question opens the file picker and is not given to the file tools", async () => {
    const seen: PickPathOptions[] = [];
    const { view, answers, folders, restore } = open(ask(PathKind.File), async (options) => (seen.push(options), String.raw`C:\Users\a.png`));
    fireEvent.click(view.getByRole("button", { name: "Choose file…" }));
    await waitFor(() => expect((view.getByLabelText(/Path of the file/) as HTMLInputElement).value).toBe(String.raw`C:\Users\a.png`));
    fireEvent.click(view.getByRole("button", { name: "Send answers" }));
    await waitFor(() => expect(answers.length).toBe(1));
    expect(seen[0]!.kind).toBe("file");
    expect(folders).toEqual([]);
    restore();
  });

  test("a cancelled dialog changes nothing, and sending empty declines", async () => {
    const { view, answers, restore } = open(ask(PathKind.Folder), async () => null);
    fireEvent.click(view.getByRole("button", { name: "Choose folder…" }));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect((view.getByLabelText(/Path of the folder/) as HTMLInputElement).value).toBe("");
    fireEvent.click(view.getByRole("button", { name: "Send answers" }));
    await waitFor(() => expect(answers).toEqual([[]]));
    restore();
  });

  test("a plain web page has no dialog: the path is typed", async () => {
    const { view, answers, folders, restore } = open(ask(PathKind.Folder));
    expect(view.queryByRole("button", { name: "Choose folder…" })).toBeNull();
    fireEvent.change(view.getByLabelText(/Path of the folder/), { target: { value: DOWNLOADS } });
    fireEvent.click(view.getByRole("button", { name: "Send answers" }));
    await waitFor(() => expect(answers).toEqual([[{ questionId: "images", chosen: [], custom: DOWNLOADS }]]));
    expect(folders).toEqual([DOWNLOADS]);
    restore();
  });
});
