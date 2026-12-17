import { afterEach, beforeAll, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";

// Dom.ts installs happy-dom: it must be evaluated before React DOM and Base UI load (they read `document` at import).
import { cleanup, fireEvent, render, releaseDom, waitFor, waitUntilGone, within } from "./Dom";

import { App } from "@agent-harness/app/App";
import type { Connection } from "@agent-harness/app/connection/Connect";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { resetPluginState } from "@agent-harness/app/lib/PluginState";
import { resetLayouts } from "@agent-harness/app/features/layout/LayoutStore";
import { resetDrawers } from "@agent-harness/app/features/chat/WorkDrawerState";

import { agentTests } from "./AgentUi";
import { agentsSettingsTests } from "./AgentsSettingsUi";
import { archivedSessionsTests } from "./ArchivedSessionsUi";
import { attachmentsDialogTests } from "./AttachmentsDialogUi";
import { axeTests } from "./AxeUi";
import { boardTests } from "./BoardUi";
import { busRestTests } from "./BusRestUi";
import { chatTests } from "./ChatUi";
import { composerTests } from "./ComposerUi";
import { inspectTests } from "./InspectUi";
import { notificationsTests } from "./NotificationsUi";
import { operationsTests } from "./OperationsUi";
import { harnessSelectorTests } from "./HarnessSelectorUi";
import { permissionTests } from "./PermissionUi";
import { promptsTests } from "./PromptsUi";
import { promptLibraryTests } from "./PromptLibraryUi";
import { projectsPageAxeTests, projectsPageTests } from "./ProjectsPageUi";
import { crashTests } from "./CrashUi";
import { dismissTests } from "./DismissUi";
import { extensionsTests } from "./ExtensionsUi";
import { foundationTests } from "./FoundationUi";
import { landingTests } from "./LandingUi";
import { labelsTests } from "./LabelsUi";
import { liveUiTests } from "./LiveUi";
import { manifestTests } from "./ManifestUi";
import { mcpSettingsTests } from "./McpUi";
import { messageActionsTests } from "./MessageActionsUi";
import { modelsTests } from "./ModelsUi";
import { modelSelectorTests } from "./ModelSelectorUi";
import { mentionPickerTests } from "./MentionPickerUi";
import { pickerTests } from "./PickerUi";
import { pickersTests } from "./PickersUi";
import { queueTests } from "./QueueUi";
import { screenTests } from "./ScreensUi";
import { sessionMenuTests } from "./SessionMenuUi";
import { separatorsTests } from "./SeparatorsUi";
import { sessionsTests } from "./SessionsUi";
import { webhooksTests } from "./WebhooksUi";
import { sidebarTests } from "./SidebarUi";
import { sidebarAgentsTests } from "./SidebarAgentsUi";
import { nestedChildrenTests } from "./NestedChildrenUi";
import { slotTests } from "./SlotsUi";
import { splitTests } from "./SplitUi";
import { composerApiTests } from "./ComposerApiUi";
import { modulesTests } from "./ModulesUi";
import { fileExplorerTests } from "./FileExplorerUi";
import { surfacesTests } from "./SurfacesUi";
import { subAgentTests } from "./SubAgentUi";
import { historyTests } from "./HistoryUi";
import { historyHostsTests } from "./HistoryHostsUi";
import { historySettingsTests } from "./HistorySettingsUi";
import { typeSettingsTests } from "./TypeSettingsUi";
import { uploadQueueTests } from "./UploadQueueUi";

// The screens, in the browser's DOM (happy-dom), on the demo backend: what a person does, step by step. The logic underneath is proved in
// Feed, Demo, Sidecar and Markdown; these prove the screens wire it together.

releaseDom();

// A cold lazy chunk plus a session round trip can take over bun's 5 s per-test default on a busy machine; the waits inside the tests carry the real ceilings (Dom.ts).
setDefaultTimeout(30_000);

const demoConnection = (): Connection => {
  const demo = createDemoBackend({ validate: true });
  return { mode: "demo", client: demo.client, label: "Demo data (in memory)", dispose: () => demo.client.close() };
};

const open = (hash: string, connection = demoConnection()) => {
  window.location.hash = hash;
  const view = render(<App connection={connection} />);
  return { fireEvent, waitFor, within, view, connection };
};

/** Create a session from the sessions screen the way a person does; resolves once its chat is open. */
async function createSession(ui: ReturnType<typeof open>, model = "Demo Careful"): Promise<void> {
  const { fireEvent, waitFor, view } = ui;
  await waitFor(() => view.getByText("No sessions yet"));
  fireEvent.click(view.getByText("New session"));
  fireEvent.click(await view.findByLabelText("Choose a model"));
  fireEvent.click(await waitFor(() => within(document.body).getByRole("menuitemradio", { name: model })));
  fireEvent.click(view.getByText("Create"));
  await waitFor(() => view.getByLabelText("Message"));
}

async function say(ui: ReturnType<typeof open>, text: string): Promise<void> {
  const { fireEvent, view } = ui;
  fireEvent.change(view.getByLabelText("Message"), { target: { value: text } });
  fireEvent.click(view.getByLabelText("Send"));
}

// The screens are lazy chunks (routes load them on first use); loading them once up front keeps the first test of each from paying the import.
beforeAll(async () => {
  await Promise.all([
    ...["attachments/AttachmentsScreen", "attachments/FileScreen", "chat/ChatScreen", "memory/MemoryScreen", "models/ModelsScreen", "panels/PanelScreen", "search/SearchScreen", "sessions/NewSessionScreen", "sessions/SessionsScreen", "settings/SettingsScreen", "traces/TraceScreen"].map(
      (screen) => import(`@agent-harness/app/screens/${screen}`),
    ),
    import("@agent-harness/app/features/palette/CommandPalette"),
    import("@agent-harness/app/features/attachments/AttachmentsBody"),
    import("@agent-harness/app/features/chat/QueuePanel"),
    import("@agent-harness/app/features/subagents/SubAgentMenu"),
    import("@agent-harness/app/features/chat/ComposerContextMenuPicker"),
    import("@agent-harness/app/features/chat/PlusLists"),
    import("@agent-harness/app/features/chat/RunDialogs"),
    import("@agent-harness/app/features/layout/DockviewView"),
  ]);
}, 60_000); // a cold start transpiles every screen and the dock library: well over the 5 s a hook gets by default

beforeEach(() => {
  window.location.hash = "";
  resetPluginState(); // the options and the saved dock layouts, in the storage and in memory
  resetLayouts(); // and the dock layouts in memory: a pane one test opened must not be open in the next
  resetDrawers(); // and the "Worked for" drawers: the demo repeats turn ids from one test to the next
});
afterEach(() => cleanup());

describe("sessions", () => {
  test("a new session is created with a model from the list, and its chat opens", async () => {
    const ui = open("#/sessions/all");
    await createSession(ui);
    expect(window.location.hash).toMatch(/^#\/chats\/sessions\/session-\d+$/);
    expect(within(document.querySelector("main")!).getAllByText("Untitled session")).toHaveLength(2); // the header and the dock tab
    expect((await ui.connection.client.sessions.list({})).items[0]!.labels).toEqual({ model: "demo:careful" });
  });

  test("the list filters by what is typed, and the home path opens the chats workspace", async () => {
    const connection = demoConnection();
    await connection.client.sessions.create({ title: "Budget review", labels: { model: "demo:fast" } });
    await connection.client.sessions.create({ title: "Travel plan" });
    const home = open("#/", connection);
    await home.waitFor(() => expect(window.location.hash).toBe("#/chats"));
    cleanup();
    const ui = open("#/sessions/all", connection);
    await ui.waitFor(() => within(document.querySelector("main")!).getByText("Budget review"));
    ui.fireEvent.change(ui.view.getByLabelText("Search sessions"), { target: { value: "demo:fast" } });
    await waitUntilGone(() => within(document.querySelector("main")!).queryByText("Travel plan"));
    expect(within(document.querySelector("main")!).getByText("Budget review")).toBeTruthy();
    ui.fireEvent.change(ui.view.getByLabelText("Search sessions"), { target: { value: "zzz" } });
    await ui.waitFor(() => ui.view.getByText("No session matches"));
  });
});

describe("chat", () => {
  test("a message streams to a final answer and the turn shows its state", async () => {
    const ui = open("#/sessions/all");
    await createSession(ui);
    await say(ui, "hello there");
    await ui.waitFor(() => ui.view.getByText("You said: hello there"), { timeout: 3000 });
    await ui.waitFor(() => expect(ui.view.getAllByRole("button", { name: "Message options" })).toHaveLength(2));
    expect(within(document.querySelector("main")!).getAllByText("hello there")).toHaveLength(3); // the session title (from the first message) in the header and in the dock tab, and the message
  });

  test("a tool call needs approval inline: collapsed with its input, approved, then done with its output", async () => {
    const ui = open("#/sessions/all");
    await createSession(ui);
    await say(ui, "please approve this note");
    const card = await ui.waitFor(() => ui.view.getByRole("region", { name: "Approval for write_note" }), { timeout: 3000 });
    expect(ui.within(card).getByText(/please approve this note/)).toBeTruthy();

    ui.fireEvent.click(ui.within(card).getByText("Approve"));
    await ui.waitFor(() => ui.view.getByText("Done: the note is saved."), { timeout: 3000 });
    // the ended turn folds its steps into the "Worked for" row: the person opens it to see the call
    ui.fireEvent.click(await ui.waitFor(() => ui.view.getByText(/^Worked/), { timeout: 3000 }));
    const tool = ui.view.container.querySelector("[data-tool=write_note]")!;
    expect(tool.getAttribute("data-status")).toBe("succeeded");
    expect(ui.view.queryByText(/saved note 1/)).toBeNull(); // collapsed: the output is not in the page until the line is opened
    ui.fireEvent.click(ui.within(tool as HTMLElement).getByText("Ran write_note"));
    await ui.waitFor(() => ui.view.getByText(/saved note 1/));
    expect(ui.view.queryByRole("region", { name: "Approval for write_note" })).toBeNull();
  });

  test("a denied approval ends with the agent's note and the call marked denied", async () => {
    const ui = open("#/sessions/all");
    await createSession(ui);
    await say(ui, "approve this one");
    const card = await ui.waitFor(() => ui.view.getByRole("region", { name: "Approval for write_note" }), { timeout: 3000 });
    ui.fireEvent.click(ui.within(card).getByText("Deny"));
    await ui.waitFor(() => ui.view.getByText("Understood, I did not save the note."), { timeout: 3000 });
    ui.fireEvent.click(await ui.waitFor(() => ui.view.getByText(/^Worked/), { timeout: 3000 }));
    expect(ui.view.container.querySelector("[data-tool=write_note][data-status=denied]")).not.toBeNull();
  });

  test("an unknown session shows the error", async () => {
    const ui = open("#/sessions/nope");
    const message = await ui.waitFor(() => ui.view.getByText("This session or project no longer exists."), { timeout: 3000 });
    expect(message.closest("[role=alert]")).not.toBeNull(); // the unresolved workspace says so
  });
});

screenTests();
sessionsTests();
sessionMenuTests();
foundationTests();
landingTests();
crashTests();
dismissTests();
chatTests();
composerTests();
permissionTests();
harnessSelectorTests();
inspectTests();
queueTests();
subAgentTests();
busRestTests();
agentTests();
agentsSettingsTests();
archivedSessionsTests();
webhooksTests();
promptsTests();
promptLibraryTests();
projectsPageTests();
projectsPageAxeTests();
pickerTests();
mentionPickerTests();
pickersTests();
modelSelectorTests();
messageActionsTests();
separatorsTests();
sidebarTests();
sidebarAgentsTests();
nestedChildrenTests();
splitTests();
slotTests();
manifestTests();
surfacesTests();
fileExplorerTests();
modulesTests();
composerApiTests();
liveUiTests();
extensionsTests();
historyTests();
historyHostsTests();
historySettingsTests();
typeSettingsTests();
operationsTests();
modelsTests();
mcpSettingsTests();
attachmentsDialogTests();
uploadQueueTests();
labelsTests();
boardTests();
notificationsTests();
axeTests();
