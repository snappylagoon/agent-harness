import { afterEach, expect, test } from "bun:test";

import { cleanup, quietActEnvironment, releaseDom, render, waitFor, waitUntilGone, within } from "./Dom";

import { ClientProvider } from "@agent-harness/app/client/ClientProvider";
import { QueryClientProvider, createQueryClient, keys } from "@agent-harness/app/client/Query";
import type { Connection } from "@agent-harness/app/connection/Connect";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { AutomationProvider } from "@agent-harness/app/features/automation/AutomationProvider";
import { LayoutScopeKind, PaneKind } from "@agent-harness/app/features/layout/Constants";
import DockviewView from "@agent-harness/app/features/layout/DockviewView";
import { defaultLayout, openPane, openSessionPane } from "@agent-harness/app/features/layout/Layout";
import { SessionList } from "@agent-harness/app/features/sidebar/SessionList";
import { SessionPicker } from "@agent-harness/app/features/sessions/SessionPicker";
import { SubAgentChip } from "@agent-harness/app/features/subagents/SubAgentChip";
import { SessionsScreen } from "@agent-harness/app/screens/sessions/SessionsScreen";
import { ProjectsScreen } from "@agent-harness/app/screens/projects/ProjectsScreen";
import { AppLocalization } from "@agent-harness/app/features/localization/AppLocalization";
import { SessionActivity } from "@agent-harness/protocol";
import type { ReactNode } from "react";

quietActEnvironment();
releaseDom();
afterEach(cleanup);

function world() {
  const demo = createDemoBackend({ validate: true });
  const queries = createQueryClient();
  const connection: Connection = { mode: "demo", client: demo.client, label: "Demo", dispose: () => demo.client.close() };
  const show = (node: ReactNode) => render(
    <AppLocalization>
      <ClientProvider value={connection}>
        <QueryClientProvider client={queries}>
          <AutomationProvider>{node}</AutomationProvider>
        </QueryClientProvider>
      </ClientProvider>
    </AppLocalization>,
  );
  return { demo, queries, show };
}

test("a running turn spins blue and background work spins gray, each with its own name", async () => {
  const { demo, show } = world();
  const turn = (await demo.client.sessions.create({ title: "Alpha" })).session.id;
  const background = (await demo.client.sessions.create({ title: "Beta" })).session.id;
  await demo.client.sessions.create({ title: "Gamma" });
  demo.client.sessions.activity = async () => ({ items: [{ sessionId: turn, projectId: null, activity: SessionActivity.Turn }, { sessionId: background, projectId: null, activity: SessionActivity.Background }] });

  const view = show(<SessionList query="" currentId={null} projectId={null} />);
  const rowOf = (name: string): HTMLElement => view.getByText(name).closest("li")!;
  await waitFor(() => view.getByRole("img", { name: "Working" }));

  const toneOf = (name: string): string => rowOf(name).querySelector("[data-slot=session-working]")!.getAttribute("class")!;
  expect(within(rowOf("Alpha")).getByRole("img", { name: "Working" })).toBeTruthy();
  expect(toneOf("Alpha")).toContain("text-sky-700");
  expect(within(rowOf("Beta")).getByRole("img", { name: "Background work" })).toBeTruthy();
  expect(toneOf("Beta")).toContain("text-muted-foreground");
  expect(rowOf("Gamma").querySelector("[data-slot=session-working]")).toBeNull();
});

test("an idle chat with working sub-agents shows gray activity on chat and session management surfaces", async () => {
  const { demo, show } = world();
  const lead = (await demo.client.sessions.create({ title: "Lead" })).session.id;
  await demo.client.turns.start({ sessionId: lead, message: "delegate a crew hold" });
  await waitFor(async () => {
    const { items } = await demo.client.sessions.activity({});
    expect(items.find((item) => item.sessionId === lead)?.activity).toBe(SessionActivity.Background);
  });

  const view = show(<>
    <header aria-label="Chat header"><SessionPicker currentId={lead} title="Lead" /></header>
    <SubAgentChip sessionId={lead} />
    <SessionsScreen />
  </>);
  const header = within(view.getByRole("banner", { name: "Chat header" }));
  const chip = await waitFor(() => view.getByRole("button", { name: /3 subagents, Background work/ }));
  const row = (await waitFor(() => view.getByRole("link", { name: "Lead" }))).closest("[role=listitem]") as HTMLElement;
  expect(header.getByRole("img", { name: "Background work" })).toBeTruthy();
  expect(within(row).getByRole("img", { name: "Background work" })).toBeTruthy();
  const working = chip.querySelector("[data-slot=session-working]")!;
  expect(working.getAttribute("data-activity")).toBe(SessionActivity.Background);
  expect(working.querySelector("[data-slot=activity-dots]")).not.toBeNull();
});

test("a project with a busy session has a named gray spinner in the projects list", async () => {
  const { demo, show } = world();
  const busy = (await demo.client.projects.create({ name: "Busy" })).id;
  await demo.client.projects.create({ name: "Quiet" });
  demo.client.sessions.activity = async () => ({ items: [{ sessionId: "s1", projectId: busy, activity: SessionActivity.Turn }] });

  const view = show(<ProjectsScreen />);
  const spinner = await waitFor(() => view.getByRole("img", { name: "Work is running in this project" }));
  expect(spinner.closest("a")!.textContent).toContain("Busy");
  expect(spinner.getAttribute("class")).toContain("text-muted-foreground");
  expect(spinner.querySelector("[data-slot=activity-dots] [data-slot=dot-matrix]")!.getAttribute("data-pattern")).toMatch(/^custom-/);
  expect(view.getByText("Quiet").closest("a")!.querySelector("[data-slot=project-working]")).toBeNull();
});

test("dock chat tabs show blue turn and gray background spinners, omit them on idle or non-chat tabs, and clear when idle", async () => {
  const { demo, queries, show } = world();
  const turn = (await demo.client.sessions.create({ title: "Alpha" })).session.id;
  const background = (await demo.client.sessions.create({ title: "Beta" })).session.id;
  const idle = (await demo.client.sessions.create({ title: "Gamma" })).session.id;
  let items = [
    { sessionId: turn, projectId: null, activity: SessionActivity.Turn },
    { sessionId: background, projectId: null, activity: SessionActivity.Background },
  ];
  demo.client.sessions.activity = async () => ({ items });

  const base = defaultLayout({ kind: LayoutScopeKind.Global, id: "" });
  const withAlpha = openSessionPane(base, turn, { mode: "open-or-activate", title: "Alpha" });
  const withBeta = openSessionPane(withAlpha, background, { mode: "open-or-activate", title: "Beta" });
  const withGamma = openSessionPane(withBeta, idle, { mode: "open-or-activate", title: "Gamma" });
  const withTasks = openPane(withGamma, "tasks:1", { kind: PaneKind.Tasks, title: "Tasks" });
  const doc = openPane(withTasks, "terminal:1", { kind: PaneKind.Terminal, title: "Terminal" });

  const view = show(<DockviewView doc={doc} renderPane={() => null} onLayoutChange={() => undefined} />);
  const alphaTab = await waitFor(() => view.getByRole("tab", { name: "Alpha" }));
  const betaTab = view.getByRole("tab", { name: "Beta" });
  const gammaTab = view.getByRole("tab", { name: "Gamma" });
  const tasksTab = view.getByRole("tab", { name: "Tasks" });
  const terminalTab = view.getByRole("tab", { name: "Terminal" });

  await waitFor(() => within(alphaTab).getByRole("img", { name: "Working" }));

  const alphaStatus = alphaTab.querySelector<HTMLElement>("[data-slot=tab-session-status]")!;
  expect(alphaStatus.getAttribute("data-status")).toBe(SessionActivity.Turn);
  expect(alphaStatus.getAttribute("title")).toBe("Working");
  const alphaSpinner = alphaTab.querySelector<HTMLElement>("[data-slot=session-working]")!;
  expect(alphaSpinner.getAttribute("data-activity")).toBe(SessionActivity.Turn);
  expect(alphaTab.querySelector("[data-slot=session-working]")!.getAttribute("class")).toContain("text-sky-700");

  const betaStatus = betaTab.querySelector<HTMLElement>("[data-slot=tab-session-status]")!;
  expect(within(betaTab).getByRole("img", { name: "Background work" })).toBe(betaStatus);
  expect(betaStatus.getAttribute("data-status")).toBe(SessionActivity.Background);
  expect(betaStatus.getAttribute("title")).toBe("Background work");
  const betaSpinner = betaTab.querySelector<HTMLElement>("[data-slot=session-working]")!;
  expect(betaSpinner.getAttribute("data-activity")).toBe(SessionActivity.Background);
  expect(betaTab.querySelector("[data-slot=session-working]")!.getAttribute("class")).toContain("text-muted-foreground");

  expect(gammaTab.querySelector("[data-slot=session-working]")).toBeNull();
  expect(gammaTab.querySelector("[data-slot=tab-session-status]")).toBeNull();
  expect(tasksTab.querySelector("[data-slot=session-working]")).toBeNull();
  expect(terminalTab.querySelector("[data-slot=session-working]")).toBeNull();

  const blueMatrix = alphaSpinner.querySelector("[data-slot=dot-matrix]");
  expect(blueMatrix).not.toBeNull();
  items = [{ sessionId: turn, projectId: null, activity: SessionActivity.Background }];
  await queries.invalidateQueries({ queryKey: keys.sessions.activity });
  await waitFor(() => within(alphaTab).getByRole("img", { name: "Background work" }));
  expect(alphaTab.querySelector("[data-slot=dot-matrix]")).not.toBe(blueMatrix);

  items = [];
  await queries.invalidateQueries({ queryKey: keys.sessions.activity });
  await waitUntilGone(() => alphaTab.querySelector("[data-slot=session-working]"));
  expect(betaTab.querySelector("[data-slot=session-working]")).toBeNull();
  expect(alphaTab.querySelector("[data-slot=tab-session-status]")).toBeNull();
  expect(betaTab.querySelector("[data-slot=tab-session-status]")).toBeNull();
});

test("tab preview header shows the chat session activity spinner while hovering a working tab", async () => {
  const { demo, show } = world();
  const turn = (await demo.client.sessions.create({ title: "Alpha" })).session.id;
  demo.client.sessions.activity = async () => ({ items: [{ sessionId: turn, projectId: null, activity: SessionActivity.Turn }] });
  const doc = openSessionPane(defaultLayout({ kind: LayoutScopeKind.Global, id: "" }), turn, { mode: "open-or-activate", title: "Alpha" });

  const view = show(<DockviewView doc={doc} renderPane={() => null} onLayoutChange={() => undefined} />);
  const alphaTab = await waitFor(() => view.getByRole("tab", { name: "Alpha" }));
  await waitFor(() => within(alphaTab).getByRole("img", { name: "Working" }));

  const trigger = alphaTab.querySelector<HTMLElement>(".dv-default-tab")!;
  trigger.dispatchEvent(new MouseEvent("mouseenter", { bubbles: true }));
  trigger.dispatchEvent(new MouseEvent("mousemove", { bubbles: true }));
  const preview = await waitFor(() => {
    const found = document.querySelector<HTMLElement>('[data-slot="tab-preview"][data-open]');
    if (found === null) throw new Error("waiting for tab preview");
    return found;
  }, { timeout: 2000 });
  expect(within(preview).getByRole("img", { name: "Working" })).toBeTruthy();
  expect(preview.querySelector("[data-slot=session-working]")?.getAttribute("data-activity")).toBe(SessionActivity.Turn);
});

test("fallback workspace chat tabs show the session activity spinner and keep their tab name", async () => {
  const { SidebarProvider } = await import("@agent-harness/app/components/ui/sidebar");
  const { ThemeProvider } = await import("@agent-harness/app/features/theme/ThemeProvider");
  const { PaneHost } = await import("@agent-harness/app/features/layout/PaneHost");
  const { resetLayouts, updateLayout } = await import("@agent-harness/app/features/layout/LayoutStore");
  const { resetFlags, setFlag } = await import("@agent-harness/app/features/settings/Flags");
  setFlag("dockEnabled", false);
  resetLayouts();
  try {
    const { demo, show } = world();
    const turn = (await demo.client.sessions.create({ title: "Alpha" })).session.id;
    const background = (await demo.client.sessions.create({ title: "Beta" })).session.id;
    const idle = (await demo.client.sessions.create({ title: "Gamma" })).session.id;
    demo.client.sessions.activity = async () => ({
      items: [
        { sessionId: turn, projectId: null, activity: SessionActivity.Turn },
        { sessionId: background, projectId: null, activity: SessionActivity.Background },
      ],
    });
    const scope = { kind: LayoutScopeKind.Global, id: "" } as const;
    updateLayout(scope, (base) => {
      const a = openSessionPane(base, turn, { mode: "open-or-activate", title: "Alpha" });
      const b = openSessionPane(a, background, { mode: "open-or-activate", title: "Beta" });
      return openSessionPane(b, idle, { mode: "open-or-activate", title: "Gamma" });
    });

    const view = show(<ThemeProvider><SidebarProvider><PaneHost scope={scope} /></SidebarProvider></ThemeProvider>);
    const alphaTab = await waitFor(() => view.getByRole("tab", { name: "Alpha" }));
    const betaTab = view.getByRole("tab", { name: "Beta" });
    const gammaTab = view.getByRole("tab", { name: "Gamma" });

    await waitFor(() => within(alphaTab).getByRole("img", { name: "Working" }));
    expect(alphaTab.querySelector("[data-slot=session-working]")!.getAttribute("class")).toContain("text-sky-700");
    expect(within(betaTab).getByRole("img", { name: "Background work" })).toBeTruthy();
    expect(betaTab.querySelector("[data-slot=session-working]")!.getAttribute("class")).toContain("text-muted-foreground");
    expect(gammaTab.querySelector("[data-slot=session-working]")).toBeNull();
  } finally {
    resetFlags();
    resetLayouts();
  }
});
