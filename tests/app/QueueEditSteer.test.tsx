import { afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { act, useState } from "react";

import { cleanup, fireEvent, quietActEnvironment, releaseDom, render, waitFor, waitUntilGone, within } from "./Dom";

import { ClientProvider } from "@agent-harness/app/client/ClientProvider";
import { QueryClientProvider, createQueryClient } from "@agent-harness/app/client/Query";
import { SidebarProvider } from "@/components/ui/sidebar";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { Composer } from "@agent-harness/app/features/chat/Composer";
import { busTiming } from "@agent-harness/app/features/events/useBusInvalidation";
import { queueTiming } from "@agent-harness/app/features/chat/useQueue";
import { setFlag } from "@agent-harness/app/features/settings/Flags";
import { TooltipGroup } from "@agent-harness/app/features/sidebar/Tip";
import { ThemeProvider } from "@agent-harness/app/features/theme/ThemeProvider";
import { boxKey, readBox, writeBox } from "@agent-harness/app/modules/ComposerApi";

quietActEnvironment();
releaseDom();

const disposals: Array<() => void> = [];
const savedQueue = { ...queueTiming };
const savedBus = { ...busTiming };
let urls: ReturnType<typeof spyOn>;
let created = 0;

beforeAll(async () => {
  await Promise.all([
    import("@agent-harness/app/features/chat/QueuePanel"),
    import("@agent-harness/app/features/chat/ComposerCodeMirror"),
  ]);
});

beforeEach(() => {
  busTiming.debounceMs = 20;
  queueTiming.renewMs = 40;
  urls = spyOn(URL, "createObjectURL").mockImplementation(() => `blob:t${++created}`);
  spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  for (const dispose of disposals.splice(0)) dispose();
  Object.assign(queueTiming, savedQueue);
  Object.assign(busTiming, savedBus);
  setFlag("composerCodemirror", false);
  urls.mockRestore();
});

const draftOf = (sessionId: string) => readBox(boxKey(sessionId)).draft;
const waiting = async (client: ReturnType<typeof createDemoBackend>["client"], sessionId: string) =>
  (await client.turns.queue.list({ sessionId })).items.map((item) => ({
    id: item.id,
    kind: item.kind,
    text: item.content.content.map((block) => (block.kind === "text" ? block.text : "")).join(""),
  }));

async function openComposer(codemirror: boolean, message = "approve it") {
  setFlag("composerCodemirror", codemirror);
  const demo = createDemoBackend({ validate: true });
  const queries = createQueryClient();
  disposals.push(() => {
    queries.clear();
    demo.client.close();
  });
  const { session } = await demo.client.sessions.create({});
  const turn = (await demo.client.turns.start({ sessionId: session.id, message })).turn!;
  let setRunning: (next: boolean) => void = () => undefined;

  function Harness() {
    const [running, updateRunning] = useState(true);
    setRunning = updateRunning;
    return (
      <QueryClientProvider client={queries}>
        <ClientProvider value={{ client: demo.client, mode: "demo", label: "Demo" }}>
          <ThemeProvider>
            <SidebarProvider>
              <TooltipGroup>
                <Composer
                  sessionId={session.id}
                  labels={session.labels}
                  running={running}
                  onSend={async () => {}}
                  onStop={() => {
                    void demo.client.turns.cancel({ sessionId: session.id, turnId: turn.id });
                  }}
                />
              </TooltipGroup>
            </SidebarProvider>
          </ThemeProvider>
        </ClientProvider>
      </QueryClientProvider>
    );
  }

  const view = render(<Harness />);
  const editor = codemirror
    ? await waitFor(() => {
      const found = view.container.querySelector<HTMLElement>(".cm-content");
      if (found === null) throw new Error("the editor is still loading");
      return found;
    }, { timeout: 5000 })
    : await waitFor(() => view.getByLabelText("Message") as HTMLTextAreaElement, { timeout: 5000 });
  const form = within(editor.closest("form")!);
  await waitFor(() => form.getByRole("button", { name: "Stop" }));
  const setText = async (text: string) => {
    if (codemirror) {
      writeBox(boxKey(session.id), { draft: text, files: readBox(boxKey(session.id)).files });
      await waitFor(() => expect(editor.textContent).toBe(text));
    } else {
      fireEvent.change(editor, { target: { value: text } });
    }
  };
  return { client: demo.client, queries, sessionId: session.id, turn, view, editor, form, setText, setRunning: (next: boolean) => setRunning(next) };
}

async function openQueue(ui: Awaited<ReturnType<typeof openComposer>>, ...texts: string[]) {
  for (const text of texts) {
    await ui.client.turns.start({ sessionId: ui.sessionId, message: text });
  }
  await ui.queries.invalidateQueries();
  const chip = await waitFor(() => within(document.body).getByRole("button", { name: `Queued messages (${texts.length})` }));
  if (chip.getAttribute("aria-expanded") === "false") fireEvent.click(chip);
  const menu = await waitFor(() => within(document.body).getByRole("region", { name: "Queued messages" }));
  await waitFor(() => within(menu).getByText(texts[0]!));
  return menu;
}

describe.each([
  ["textarea", false],
  ["CodeMirror", true],
] as const)("editing a queued message (%s)", (_editorName, codemirror) => {
  test("Enter saves the edited message back to the queue", async () => {
    const ui = await openComposer(codemirror);
    await ui.setText("stashed draft");
    const menu = await openQueue(ui, "first", "second");

    fireEvent.click(within(within(menu).getByText("first").closest("[data-slot=queue-item]") as HTMLElement).getByRole("button", { name: "Edit message" }));
    await waitFor(() => ui.form.getByRole("button", { name: "Save edit" }));
    await ui.setText("first, saved");
    fireEvent.keyDown(ui.editor, { key: "Enter" });

    await waitUntilGone(() => ui.form.queryByRole("button", { name: "Save edit" }));
    expect(draftOf(ui.sessionId)).toBe("stashed draft");
    expect(await waiting(ui.client, ui.sessionId)).toEqual([
      expect.objectContaining({ kind: "message", text: "first, saved" }),
      expect.objectContaining({ kind: "message", text: "second" }),
    ]);
  });

  test.each([
    ["Ctrl+Enter", { ctrlKey: true }],
    ["Cmd+Enter", { metaKey: true }],
  ])("%s commits the edit, promotes it to steer, and restores the stashed draft", async (_keyName, modifier) => {
    const ui = await openComposer(codemirror);
    await ui.setText("stashed draft");
    const menu = await openQueue(ui, "first", "second");

    fireEvent.click(within(within(menu).getByText("second").closest("[data-slot=queue-item]") as HTMLElement).getByRole("button", { name: "Edit message" }));
    await waitFor(() => ui.form.getByRole("button", { name: "Save edit" }));
    await ui.setText("second, steered");
    fireEvent.keyDown(ui.editor, { key: "Enter", ...modifier });

    await waitUntilGone(() => ui.form.queryByRole("button", { name: "Save edit" }));
    expect(draftOf(ui.sessionId)).toBe("stashed draft");
    await waitFor(() => within(within(menu).getByRole("region", { name: "Steering (said right away)" })).getByText("second, steered"));
    expect(within(within(menu).getByRole("region", { name: "Queued (next turns)" })).queryByText("second, steered")).toBeNull();
    expect(await waiting(ui.client, ui.sessionId)).toEqual([
      expect.objectContaining({ kind: "message", text: "first" }),
      expect.objectContaining({ kind: "steer", text: "second, steered" }),
    ]);
  });

  test("Ctrl+Enter on an empty draft while editing does nothing", async () => {
    const ui = await openComposer(codemirror);
    await ui.setText("ready");
    const menu = await openQueue(ui, "first");

    fireEvent.click(within(within(menu).getByText("first").closest("[data-slot=queue-item]") as HTMLElement).getByRole("button", { name: "Edit message" }));
    await waitFor(() => ui.form.getByRole("button", { name: "Save edit" }));
    await ui.setText("   ");
    await waitFor(() => expect(ui.form.getByRole("button", { name: "Save edit" }).hasAttribute("disabled")).toBe(true));

    fireEvent.keyDown(ui.editor, { key: "Enter", ctrlKey: true });
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(ui.form.queryByRole("button", { name: "Save edit" })).not.toBeNull();
    expect(await waiting(ui.client, ui.sessionId)).toEqual([expect.objectContaining({ kind: "message", text: "first" })]);
  });

  test("Ctrl+Enter on a turn that takes no steer saves the edited text and shows the refusal", async () => {
    const ui = await openComposer(codemirror, "approve it, no steer");
    await ui.setText("ready");
    const menu = await openQueue(ui, "later");

    fireEvent.click(within(within(menu).getByText("later").closest("[data-slot=queue-item]") as HTMLElement).getByRole("button", { name: "Edit message" }));
    await waitFor(() => ui.form.getByRole("button", { name: "Save edit" }));
    await ui.setText("later, edited");
    fireEvent.keyDown(ui.editor, { key: "Enter", ctrlKey: true });

    await waitUntilGone(() => ui.form.queryByRole("button", { name: "Save edit" }));
    await waitFor(() => within(menu).getByText(/takes no message while it works/));
    expect(await waiting(ui.client, ui.sessionId)).toEqual([expect.objectContaining({ kind: "message", text: "later, edited" })]);
  });

  test("Ctrl+Enter after the running turn ended drains the saved edit as the next turn", async () => {
    const ui = await openComposer(codemirror);
    await ui.setText("ready");
    const menu = await openQueue(ui, "first");

    fireEvent.click(within(within(menu).getByText("first").closest("[data-slot=queue-item]") as HTMLElement).getByRole("button", { name: "Edit message" }));
    await waitFor(() => ui.form.getByRole("button", { name: "Save edit" }));
    await ui.client.turns.cancel({ sessionId: ui.sessionId, turnId: ui.turn.id });
    ui.setRunning(false);
    await waitUntilGone(() => ui.form.queryByRole("button", { name: "Stop" }));

    await ui.setText("approve it, next turn");
    fireEvent.keyDown(ui.editor, { key: "Enter", ctrlKey: true });
    await waitUntilGone(() => ui.form.queryByRole("button", { name: "Save edit" }));
    await waitFor(async () => expect((await ui.client.turns.list({ sessionId: ui.sessionId })).items).toHaveLength(2));
    expect(await waiting(ui.client, ui.sessionId)).toEqual([]);
  });
});
