import { afterEach, expect, test } from "bun:test";

import { cleanup, releaseDom, render, waitFor, within } from "./Dom";

import { ClientProvider } from "@agent-harness/app/client/ClientProvider";
import { QueryClientProvider, createQueryClient } from "@agent-harness/app/client/Query";
import type { Connection } from "@agent-harness/app/connection/Connect";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { AutomationProvider } from "@agent-harness/app/features/automation/AutomationProvider";
import { SessionList } from "@agent-harness/app/features/sidebar/SessionList";
import { ProjectsScreen } from "@agent-harness/app/screens/projects/ProjectsScreen";
import { AppLocalization } from "@agent-harness/app/features/localization/AppLocalization";
import { SessionActivity } from "@agent-harness/protocol";
import type { ReactNode } from "react";

releaseDom();
afterEach(cleanup);

function world() {
  const demo = createDemoBackend({ validate: true });
  const connection: Connection = { mode: "demo", client: demo.client, label: "Demo", dispose: () => demo.client.close() };
  const show = (node: ReactNode) => render(
    <AppLocalization>
      <ClientProvider value={connection}>
        <QueryClientProvider client={createQueryClient()}>
          <AutomationProvider>{node}</AutomationProvider>
        </QueryClientProvider>
      </ClientProvider>
    </AppLocalization>,
  );
  return { demo, show };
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

  const toneOf = (name: string): string => rowOf(name).querySelector("[data-slot=spin-frame]")!.getAttribute("class")!;
  expect(within(rowOf("Alpha")).getByRole("img", { name: "Working" })).toBeTruthy();
  expect(toneOf("Alpha")).toContain("text-sky-700");
  expect(within(rowOf("Beta")).getByRole("img", { name: "Background work" })).toBeTruthy();
  expect(toneOf("Beta")).toContain("text-muted-foreground");
  expect(rowOf("Gamma").querySelector("[data-slot=session-working]")).toBeNull();
});

test("a project with a busy session has a named gray spinner in the projects list", async () => {
  const { demo, show } = world();
  const busy = (await demo.client.projects.create({ name: "Busy" })).id;
  await demo.client.projects.create({ name: "Quiet" });
  demo.client.sessions.activity = async () => ({ items: [{ sessionId: "s1", projectId: busy, activity: SessionActivity.Turn }] });

  const view = show(<ProjectsScreen />);
  const spinner = await waitFor(() => view.getByRole("img", { name: "Work is running in this project" }));
  expect(spinner.closest("a")!.textContent).toContain("Busy");
  expect(spinner.querySelector("[data-slot=spin-frame]")!.getAttribute("class")).toContain("text-muted-foreground");
  expect(view.getByText("Quiet").closest("a")!.querySelector("[data-slot=project-working]")).toBeNull();
});
