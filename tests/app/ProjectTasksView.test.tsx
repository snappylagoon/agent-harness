import { afterEach, expect, test } from "bun:test";
import { act } from "react";

import { cleanup, fireEvent, releaseDom, render, waitFor, within } from "./Dom";

import { createQueryClient, QueryClientProvider } from "@agent-harness/app/client/Query";
import { ClientProvider } from "@agent-harness/app/client/ClientProvider";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { ProjectTasksView } from "@agent-harness/app/features/board/ProjectTasksView";

releaseDom();
const disposals: Array<() => void> = [];
afterEach(() => {
  cleanup();
  for (const dispose of disposals.splice(0)) dispose();
});

async function world() {
  const demo = createDemoBackend({ validate: true });
  const client = demo.client;
  const queries = createQueryClient();
  disposals.push(() => { queries.clear(); client.close(); });
  const project = await client.projects.create({ name: "Shop", repos: [String.raw`C:\Work\shop-git`] });
  const other = await client.projects.create({ name: "Other", repos: [String.raw`C:\Work\other-git`] });
  const sessions = await Promise.all(["First", "Second"].map((title) => client.sessions.create({ title, project: project.id })));
  await client.issues.create({ projectId: project.id, title: "Project-only issue" });
  await client.issues.create({ sessionId: sessions[0]!.session.id, title: "First session issue" });
  await client.issues.create({ sessionId: sessions[1]!.session.id, title: "Second session issue" });
  await client.issues.create({ projectId: other.id, title: "Other project issue" });
  const view = render(
    <ClientProvider value={{ client, mode: "demo", label: "Project Tasks fixture" }}>
      <QueryClientProvider client={queries}><ProjectTasksView projectId={project.id} /></QueryClientProvider>
    </ClientProvider>,
  );
  return { view, client, project };
}

test("project Tasks lists project-only issues and both sessions, excluding other projects", async () => {
  const { view } = await world();
  await view.findByText("Project-only issue");
  expect(view.getByText("First session issue")).toBeTruthy();
  expect(view.getByText("Second session issue")).toBeTruthy();
  expect(view.queryByText("Other project issue")).toBeNull();
});

test("creating from project Tasks stores a project-only issue and refreshes the board", async () => {
  const { view, client, project } = await world();
  await act(async () => fireEvent.click(view.getByRole("button", { name: "New task" })));
  const body = within(document.body);
  fireEvent.change(await body.findByLabelText("Title"), { target: { value: "Created from project Tasks" } });
  await act(async () => fireEvent.click(body.getByRole("button", { name: "Create task" })));
  await waitFor(() => view.getByText("Created from project Tasks"));
  const created = (await client.issues.list({ projectId: project.id })).items.find((issue) => issue.title === "Created from project Tasks");
  expect(created?.projectId).toBe(project.id);
  expect(created?.sessionId).toBeNull();
});
