import { cleanup, fireEvent, render, releaseDom, waitFor, within } from "./Dom";
import { afterEach, expect, test } from "bun:test";
import { useState } from "react";
import { createLocalClient, type AgentClient } from "@agent-harness/client-sdk";
import { ClientProvider } from "@agent-harness/app/client/ClientProvider";
import { createQueryClient, QueryClientProvider } from "@agent-harness/app/client/Query";
import { LabelFilter, LabelsProvider, TargetLabels, useLabels } from "@agent-harness/app/features/labels/Labels";
import { LabelsTab } from "@agent-harness/app/features/settings/LabelsTab";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { LabelTargetKind } from "@agent-harness/protocol/Labels";
import { KINDS } from "@agent-harness/app/features/pickers/Kinds";
import type { PickerKind } from "@agent-harness/app/features/pickers/Kinds";

releaseDom();
const clients: AgentClient[] = [];
afterEach(async () => { cleanup(); await Promise.all(clients.splice(0).map((client) => client.close())); });
const body = () => within(document.body);

test("Labels settings creates a category and finds its labels by category name", async () => {
  const { client } = createDemoBackend({ validate: true });
  clients.push(client);
  await client.labels.create({ name: "standalone" });
  render(<ClientProvider value={{ client, mode: "demo", label: "Fixture" }}><QueryClientProvider client={createQueryClient()}><LabelsTab /></QueryClientProvider></ClientProvider>);
  fireEvent.click(await body().findByRole("button", { name: "New category", exact: true }));
  fireEvent.change(body().getByRole("textbox", { name: "Category name" }), { target: { value: "Workflow" } });
  fireEvent.click(body().getByRole("button", { name: "Save category" }));
  fireEvent.click(await body().findByRole("button", { name: "New label in workflow" }));
  fireEvent.change(body().getByRole("textbox", { name: "Label name" }), { target: { value: "review" } });
  fireEvent.click(body().getByRole("button", { name: "Save label", exact: true }));
  await body().findByRole("button", { name: "Edit label review" });
  fireEvent.change(body().getByRole("searchbox", { name: "Search labels and categories" }), { target: { value: "workflow" } });
  expect(body().getByRole("button", { name: "Edit label review" })).toBeTruthy();
  expect(body().queryByRole("button", { name: "Edit label standalone" })).toBeNull();
});

function Catalogue({ projectId }: { projectId?: string }) {
  const labels = useLabels(projectId === undefined ? LabelTargetKind.Skill : LabelTargetKind.Issue, projectId);
  const [query, setQuery] = useState("");
  return <LabelsProvider value={labels}><input aria-label="Search catalogue" value={query} onChange={(event) => setQuery(event.target.value)} /><LabelFilter />{labels.matches("one", query, "Docs") ? <div data-testid="row">Docs<TargetLabels catalogue={projectId === undefined} targetId="one" name="Docs" /></div> : null}</LabelsProvider>;
}

function open(projectId?: string, failSave = false) {
  const calls: { method: string; params: Record<string, unknown> }[] = [];
  const items = [{ id: "red", name: "review", color: "#ff0000" }];
  let assigned: string[] = [];
  let reject = failSave;
  const client = createLocalClient(async (request) => {
    const params = request.params as Record<string, unknown>;
    calls.push({ method: request.method, params });
    switch (request.method) {
      case "labels.list": return { items };
      case "labels.assignments.list": return { items: assigned.map((label_id) => ({ target_id: "one", label_id })) };
      case "labels.assignments.set":
        if (reject) { reject = false; throw new Error("Save failed"); }
        assigned = params.label_ids as string[];
        return { ok: true };
      case "labels.create": { const label = { id: "new", name: String(params.name), color: String(params.color) }; items.push(label); return { label }; }
      case "labels.update": { const label = items.find((one) => one.id === params.label_id)!; Object.assign(label, { name: params.name, color: params.color }); return { label }; }
      case "labels.delete": items.splice(items.findIndex((one) => one.id === params.label_id), 1); return { ok: true };
      default: throw new Error(`Unexpected ${request.method}`);
    }
  });
  clients.push(client);
  render(<ClientProvider value={{ client, mode: "demo", label: "Fixture" }}><QueryClientProvider client={createQueryClient()}><Catalogue {...(projectId === undefined ? {} : { projectId })} /></QueryClientProvider></ClientProvider>);
  return calls;
}

const toggleReview = (): void => {
  fireEvent.click(body().getByRole("checkbox", { name: "review" }).closest("label")!);
};

test("cancel discards draft assignments", async () => {
  const calls = open();
  await waitFor(() => expect(body().getByRole("button", { name: "Labels for Docs" }).hasAttribute("disabled")).toBe(false));
  fireEvent.click(body().getByRole("button", { name: "Labels for Docs" }));
  toggleReview();
  fireEvent.click(body().getByRole("button", { name: "Cancel", exact: true }));
  expect(calls.filter((one) => one.method === "labels.assignments.set")).toHaveLength(0);
});

test("failed assignment preserves the draft for retry and uses project scope", async () => {
  const calls = open("project-a", true);
  await waitFor(() => expect(body().getByRole("button", { name: "Labels for Docs" }).hasAttribute("disabled")).toBe(false));
  fireEvent.click(body().getByRole("button", { name: "Labels for Docs" }));
  toggleReview();
  await waitFor(() => expect(body().getByRole("button", { name: "Save labels" }).hasAttribute("disabled")).toBe(false)); fireEvent.click(body().getByRole("button", { name: "Save labels" }));
  await body().findByText("Save failed");
  expect(body().getByRole("checkbox", { name: "review" }).getAttribute("aria-checked")).toBe("true");
  await waitFor(() => expect(body().getByRole("button", { name: "Save labels" }).hasAttribute("disabled")).toBe(false)); fireEvent.click(body().getByRole("button", { name: "Save labels" }));
  await waitFor(() => expect(document.querySelector('[role="dialog"]') === null).toBe(true)); expect(calls.filter((one) => one.method === "labels.assignments.set").at(-1)?.params).toEqual({ project_id: "project-a", target_kind: LabelTargetKind.Issue, target_id: "one", label_ids: ["red"] });
  fireEvent.change(body().getByRole("textbox", { name: "Search catalogue" }), { target: { value: "review docs" } });
  expect(body().getByTestId("row")).toBeTruthy();
});

test("create selects the new label and rename preserves its assignment identity", async () => {
  const calls = open();
  await waitFor(() => expect(body().getByRole("button", { name: "Labels for Docs" }).hasAttribute("disabled")).toBe(false));
  fireEvent.click(body().getByRole("button", { name: "Labels for Docs" }));
  fireEvent.click(body().getByRole("button", { name: "New label" }));
  fireEvent.change(body().getByRole("textbox", { name: "Label name" }), { target: { value: "shipping" } });
  fireEvent.click(body().getByRole("button", { name: "Save label", exact: true }));
  await body().findByRole("checkbox", { name: "shipping" }); fireEvent.click(body().getByRole("button", { name: "Edit label shipping" })); fireEvent.change(body().getByRole("textbox", { name: "Label name" }), { target: { value: "release" } });
  fireEvent.click(body().getByRole("button", { name: "Save label", exact: true }));
  await body().findByRole("checkbox", { name: "release" }); await waitFor(() => expect(body().getByRole("button", { name: "Save labels" }).hasAttribute("disabled")).toBe(false)); fireEvent.click(body().getByRole("button", { name: "Save labels" }));
  await waitFor(() => expect(document.querySelector('[role="dialog"]') === null).toBe(true)); expect(calls.find((one) => one.method === "labels.assignments.set")?.params.label_ids).toEqual(["new"]);
  expect(within(await body().findByRole("region", { name: "Assigned labels for Docs" })).getByText("release")).toBeTruthy();
});

test("deleting a label removes its pending assignment before saving", async () => {
  const calls = open();
  await waitFor(() => expect(body().getByRole("button", { name: "Labels for Docs" }).hasAttribute("disabled")).toBe(false));
  fireEvent.click(body().getByRole("button", { name: "Labels for Docs" }));
  toggleReview();
  fireEvent.click(body().getByRole("button", { name: "Edit label review" }));
  fireEvent.click(body().getByRole("button", { name: "Delete label", exact: true }));
  const confirmation = body().getByRole("alertdialog");
  fireEvent.click(within(confirmation).getByRole("button", { name: "Delete label", exact: true }));
  await waitFor(() => expect(body().queryByRole("checkbox", { name: "review" }) === null).toBe(true));
  await waitFor(() => expect(body().getByRole("button", { name: "Save labels" }).hasAttribute("disabled")).toBe(false));
  fireEvent.click(body().getByRole("button", { name: "Save labels" }));
  await waitFor(() => expect(document.querySelector('[role="dialog"]') === null).toBe(true));
  expect(calls.find((one) => one.method === "labels.assignments.set")?.params.label_ids).toEqual([]);
});

test.each<[PickerKind, string]>([["agents", LabelTargetKind.Agent], ["prompts", LabelTargetKind.Prompt], ["skills", LabelTargetKind.Skill], ["tools", LabelTargetKind.Tool]])("%s entity picker searches assigned labels and their categories", async (kind, targetKind) => {
  const row = { id: "one", name: "one", description: "Docs", origin: "user", missing: { skills: [], mcp: [], tools: [] }, scope: null, server: null, plugin: null, access: "read" };
  const calls: Record<string, unknown>[] = [];
  const client = createLocalClient(async (request) => {
    if (request.method === "labels.list") return { items: [{ id: "red", name: "shipping", color: null, category_id: "cat" }], categories: [{ id: "cat", name: "workflow" }] };
    if (request.method === "labels.assignments.list") { calls.push(request.params); return { items: [{ target_id: "one", label_id: "red" }] }; }
    return { items: [row] };
  });
  clients.push(client);
  function PickerSource() {
    const source = KINDS[kind].useItems();
    return <output>{source.items[0]?.searchText ?? ""}</output>;
  }
  render(<ClientProvider value={{ client, mode: "demo", label: "Fixture" }}><QueryClientProvider client={createQueryClient()}><PickerSource /></QueryClientProvider></ClientProvider>);
  await waitFor(() => expect(document.querySelector("output")?.textContent).toContain("shipping workflow"));
  expect(calls[0]?.target_kind).toBe(targetKind);
});
