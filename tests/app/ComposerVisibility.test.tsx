import { afterEach, beforeAll, beforeEach, describe, expect, mock, setDefaultTimeout, spyOn, test } from "bun:test";

import { cleanup, fireEvent, releaseDom, render, waitFor, waitUntilGone, within } from "./Dom";

import { useState } from "react";
import type { ReactNode } from "react";
import { createPortal } from "react-dom";
import { toast } from "../../apps/agent-harness-app/node_modules/sonner/dist/index.mjs";

import { App } from "@agent-harness/app/App";
import { ClientProvider } from "@agent-harness/app/client/ClientProvider";
import { createQueryClient, QueryClientProvider } from "@agent-harness/app/client/Query";
import { ComposerContextMenu } from "@agent-harness/app/features/chat/ComposerContextMenu";
import type { ComposerContextMenuProps } from "@agent-harness/app/features/chat/ComposerContextMenu";
import { MENU_IDLE, MenuEventType, reduceMenu } from "@agent-harness/app/features/chat/ComposerContextMenuState";
import { LayoutScopeKind } from "@agent-harness/app/features/layout/Constants";
import { openSessionPane } from "@agent-harness/app/features/layout/Layout";
import { resetLayouts, updateLayout } from "@agent-harness/app/features/layout/LayoutStore";
import { PanelGeometry } from "@agent-harness/app/features/layout/PaneGeometry";
import { resetFlags, setFlag } from "@agent-harness/app/features/settings/Flags";
import { closeSubAgentMenu, openSubAgentMenu } from "@agent-harness/app/features/subagents";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { AgentError } from "@agent-harness/client-sdk";
import { resetPluginState } from "@agent-harness/app/lib/PluginState";
import { useManifestActions } from "@agent-harness/app/slots/Actions";
import { getSession, resetSession } from "@agent-harness/app/slots/Session";
import { SlotsProvider } from "@agent-harness/app/slots/Slot";
import { UiSlot, createSlotRegistry } from "@agent-harness/app/slots/Slots";
import type { SlotRegistry } from "@agent-harness/app/slots/Slots";

import { body, chat, type } from "./ComposerUi";

releaseDom();
setDefaultTimeout(30_000);

// A lazy chunk that loads late would make "nothing shows" pass for the wrong reason.
beforeAll(async () => {
  await Promise.all(["chat/RunDialogs", "chat/ComposerContextMenuPicker", "subagents/SubAgentMenu", "layout/DockviewView"].map((name) => import(`@agent-harness/app/features/${name}`)));
}, 60_000);
beforeEach(() => {
  window.location.hash = "";
  resetPluginState();
  resetLayouts();
});
afterEach(() => {
  closeSubAgentMenu();
  cleanup();
  resetFlags();
  resetSession();
});

/** State of its own, drawn outside its pane: what any new panel or dialog in the menu may do. */
function Surface() {
  const [count, setCount] = useState(0);
  return createPortal(<button type="button" onClick={() => setCount(count + 1)}>{`surface ${count}`}</button>, document.body);
}

function Inline() {
  const [count, setCount] = useState(0);
  return <button type="button" onClick={() => setCount(count + 1)}>{`surface ${count}`}</button>;
}

function ConfirmingNote() {
  const { run, confirm } = useManifestActions({ sessionId: "s1" });
  return <><button type="button" onClick={() => run({ type: "command", name: "archive", args: {}, params: {} } as never)}>Archive it</button>{confirm}</>;
}

function menuWorld(props: Partial<ComposerContextMenuProps>, registry: SlotRegistry = createSlotRegistry()) {
  const { client } = createDemoBackend({ validate: true });
  const queries = createQueryClient();
  const ui = (visible: boolean) => (
    <ClientProvider value={{ client, mode: "demo", label: "Fixture" }}>
      <QueryClientProvider client={queries}>
        <SlotsProvider registry={registry}>
          <PanelGeometry.Provider value={{ visible, revision: 0 }}>
            <ComposerContextMenu menu={MENU_IDLE} ask={null} picker={null} anchor={document.body} readOnly={false} ctx={{ route: "chat", sessionId: "s1" }} {...props} />
          </PanelGeometry.Provider>
        </SlotsProvider>
      </QueryClientProvider>
    </ClientProvider>
  );
  const view = render(ui(true));
  return { client, hide: () => view.rerender(ui(false)), show: () => view.rerender(ui(true)) };
}

const surface = () => body().queryByRole("button", { name: /^surface/ });
const keepsState = async (hide: () => void, show: () => void) => {
  fireEvent.click(await waitFor(() => body().getByRole("button", { name: "surface 0" })));
  hide();
  await waitUntilGone(surface);
  show();
  await waitFor(() => body().getByRole("button", { name: "surface 1" }));
};

const note = (registry: SlotRegistry, render: () => ReactNode) =>
  registry.register({ slot: UiSlot.ChatComposerContextMenu, id: "app/note", order: 1, render });

describe("the composer menu shows only while its chat is visible, and keeps its state", () => {
  test.each<[string, Partial<ComposerContextMenuProps>]>([
    ["the queue", { queue: <Inline /> }],
    ["a composer panel such as Council", { panel: { label: "Council", content: <Inline /> } }],
    ["the picker", { picker: <Surface />, menu: reduceMenu(MENU_IDLE, { type: MenuEventType.PickerOpened }) }],
    ["a notice", { notices: <Surface /> }],
  ])("%s", async (_name, props) => {
    const world = menuWorld(props);
    await keepsState(world.hide, world.show);
  });

  test("a plugin note", async () => {
    const registry = createSlotRegistry();
    note(registry, () => <Surface />);
    const world = menuWorld({}, registry);
    await keepsState(world.hide, world.show);
  });

  test("a plugin module panel", async () => {
    const registry = createSlotRegistry();
    registry.register({ slot: UiSlot.ChatComposerContextMenu, id: "app/module", order: 1, label: "Module", panel: () => null, render: () => <Inline /> });
    const world = menuWorld({}, registry);
    fireEvent.click(body().getByRole("button", { name: "Module" }));
    await keepsState(world.hide, world.show);
  });

  test("a confirmation opened by a plugin button hides, and is still asked on return", async () => {
    const registry = createSlotRegistry();
    note(registry, () => <ConfirmingNote />);
    const world = menuWorld({}, registry);
    const run = spyOn(world.client.commands, "run").mockRejectedValue(new AgentError({ code: "command_needs_confirmation", message: "confirm" }));
    fireEvent.click(body().getByRole("button", { name: "Archive it" }));
    await waitFor(() => body().getByRole("alertdialog", { name: "Run /archive?" }));
    world.hide();
    await waitUntilGone(() => body().queryByRole("alertdialog"));
    world.show();
    await waitFor(() => body().getByRole("alertdialog", { name: "Run /archive?" }));
    expect(run).toHaveBeenCalledTimes(1);
  });

  test("a plugin button's failed command is told once however often its chat is shown", async () => {
    const registry = createSlotRegistry();
    note(registry, () => <ConfirmingNote />);
    const world = menuWorld({}, registry);
    spyOn(world.client.commands, "run").mockRejectedValue(new AgentError({ code: "command_disabled", message: "off" }));
    const told = () => toast.getHistory().filter((one) => "title" in one && one.title === "/archive did not run").length;
    const before = told();
    fireEvent.click(body().getByRole("button", { name: "Archive it" }));
    await waitFor(() => expect(told()).toBe(before + 1));
    for (let i = 0; i < 3; i++) {
      world.hide();
      world.show();
    }
    expect(told()).toBe(before + 1);
  });

  test("a crashed plugin entry is counted once however often its chat is shown", async () => {
    const registry = createSlotRegistry();
    registry.register({ slot: UiSlot.ChatComposerContextMenu, id: "ui-plugins/broken.note", order: 1, render: () => { throw new Error("broken"); } });
    const logged = spyOn(console, "error").mockImplementation(mock());
    const world = menuWorld({}, registry);
    await waitFor(() => expect(Object.values(getSession().crashes)).toEqual([1]));
    for (let i = 0; i < 3; i++) {
      world.hide();
      world.show();
    }
    expect(Object.values(getSession().crashes)).toEqual([1]);
    logged.mockRestore();
  });
});

const openTab = async (root: string, sessionId: string): Promise<void> => {
  updateLayout({ kind: LayoutScopeKind.Global, id: "", sessionId: root }, (doc) => openSessionPane(doc, sessionId, { mode: "open-or-activate" }));
  await waitFor(() => expect(document.querySelector(`[data-pane-session="${sessionId}"] textarea`)).not.toBeNull());
};

const LAYOUTS = [["dock", true], ["tab list", false]] as const;

/** Holds the server's "are you sure?" back until the test lets it arrive. */
function slowConfirm(client: ReturnType<typeof createDemoBackend>["client"]) {
  let arrive: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => (arrive = resolve));
  const run = client.commands.run.bind(client.commands);
  const spy = spyOn(client.commands, "run").mockImplementation(async (...args) => {
    await gate;
    return run(...args);
  });
  return { spy, arrive: () => arrive() };
}

const asked = () => body().queryByRole("alertdialog", { name: "Run /archive?" });
const settle = () => new Promise((resolve) => setTimeout(resolve, 200));

async function sendArchive(box: HTMLElement): Promise<void> {
  type(box, "/archive");
  await waitFor(() => within(body().getByRole("listbox", { name: "Commands" })).getAllByRole("option"));
  fireEvent.keyDown(box, { key: "Enter" });
}

describe("switching tabs", () => {
  test.each(LAYOUTS)("%s: the 'Run /x?' question that arrives after its chat was left waits for it", async (_name, dock) => {
    setFlag("dockEnabled", dock);
    const ui = await chat(false);
    const other = (await ui.client.sessions.create({ title: "Beta" })).session.id;
    const slow = slowConfirm(ui.client);
    await sendArchive(ui.box);
    await waitFor(() => expect(slow.spy).toHaveBeenCalled());
    await openTab(ui.sessionId, other);
    slow.arrive();
    await settle();
    expect(asked() === null).toBe(true);
    await openTab(ui.sessionId, ui.sessionId);
    await waitFor(() => expect(asked() === null).toBe(false));
    fireEvent.click(within(asked()!).getByRole("button", { name: "Cancel" }));
    await waitUntilGone(asked);
  });

  test.each(LAYOUTS)("%s: the Subagents menu opens for one session, and only on its own tab", async (_name, dock) => {
    setFlag("dockEnabled", dock);
    const { client } = createDemoBackend({ validate: true });
    const parent = async (title: string) => {
      const id = (await client.sessions.create({ title })).session.id;
      await client.turns.start({ sessionId: id, message: "delegate it" });
      await waitFor(async () => expect((await client.sessions.children({ sessionId: id })).items[0]?.turnState).toBe("final_answer"));
      return id;
    };
    const alpha = await parent("Alpha");
    const beta = await parent("Beta");
    const ui = await chat(false, [], { connection: { mode: "demo", client, label: "Fixture", dispose: () => client.close() } });
    const chipIn = (id: string) => document.querySelector(`[data-pane-session="${id}"] [data-slot=subagent-chip]`);
    const menu = () => body().queryByRole("dialog", { name: "Subagents" });
    await openTab(ui.sessionId, alpha);
    await waitFor(() => expect(chipIn(alpha) === null).toBe(false));
    await openTab(ui.sessionId, beta);
    await waitFor(() => expect(chipIn(beta) === null).toBe(false));
    openSubAgentMenu(alpha);
    await settle();
    expect(menu() === null).toBe(true);
    expect(chipIn(beta)!.getAttribute("aria-expanded")).toBe("false");
    await openTab(ui.sessionId, alpha);
    await waitFor(() => expect(menu() === null).toBe(false));
  });
});

describe("clicking a child session in the sidebar", () => {
  test("the parent's question waits for the parent, and its draft is kept", async () => {
    const { client } = createDemoBackend({ validate: true });
    const lead = (await client.sessions.create({ title: "Lead" })).session.id;
    await client.turns.start({ sessionId: lead, message: "delegate it" });
    await waitFor(async () => expect((await client.sessions.children({ sessionId: lead })).items[0]?.turnState).toBe("final_answer"));
    const child = (await client.sessions.children({ sessionId: lead })).items[0]!.id;
    window.location.hash = `#/sessions/${lead}`;
    const view = render(<App connection={{ mode: "demo", client, label: "Fixture", dispose: () => client.close() }} />);
    const box = await waitFor(() => view.getByLabelText("Message") as HTMLTextAreaElement);
    const slow = slowConfirm(client);
    await sendArchive(box);
    await waitFor(() => expect(slow.spy).toHaveBeenCalled());
    const row = await waitFor(() => {
      const found = document.querySelector<HTMLElement>(`[data-slot=nested-agent][data-session="${child}"] button, [data-slot=strip-agent][data-session="${child}"]`);
      expect(found === null).toBe(false);
      return found!;
    });
    fireEvent.click(row);
    await waitFor(() => expect(document.querySelector(`[data-pane-session="${child}"] textarea`) === null).toBe(false));
    slow.arrive();
    await settle();
    expect(asked() === null).toBe(true);
    await openTab(lead, lead);
    await waitFor(() => expect(asked() === null).toBe(false));
    expect(box.value).toBe("/archive");
  });
});
