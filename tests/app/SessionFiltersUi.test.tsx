import { afterEach, describe, expect, test } from "bun:test";
import { useReducer } from "react";

import { choosePopupOption, cleanup, fireEvent, quietActEnvironment, releaseDom, render, within } from "./Dom";
import { ClientProvider } from "@agent-harness/app/client/ClientProvider";
import { createQueryClient, keys, QueryClientProvider } from "@agent-harness/app/client/Query";
import type { AgentClient } from "@agent-harness/client-sdk";
import { SessionFiltersButton } from "@agent-harness/app/features/sidebar/SessionFiltersButton";
import { filtersTransition, NO_FILTERS, StatusFilter, UpdatedFilter } from "@agent-harness/app/features/sidebar/SessionFilters";
import type { SessionFilters } from "@agent-harness/app/features/sidebar/SessionFilters";
import { resetStatusLabels, setStatusLabels } from "@agent-harness/app/features/sidebar/StatusLabels";

releaseDom();
quietActEnvironment();
afterEach(() => { cleanup(); setStatusLabels(false); resetStatusLabels(); });

function Harness({ projectId, initial }: { projectId: string | null; initial: SessionFilters }) {
  const [filters, send] = useReducer(filtersTransition, initial);
  return <><SessionFiltersButton projectId={projectId} filters={filters} send={send} /><output aria-label="Filter state">{JSON.stringify(filters)}</output></>;
}

async function open(projectId: string | null = null, initial = NO_FILTERS) {
  // Session discovery is served by the scoped query cache; no unrelated backend services are needed.
  const client = { projects: { workspaces: { list: async () => ({ items: [], external: [] }) } } } as unknown as AgentClient;
  const queries = createQueryClient();
  const rows = Array.from({ length: 60 }, (_, i) => ({ id: `session-${i}`, title: `Session ${i}`, agentRef: `agent-${i}`, labels: { model: `model-${i}` }, state: "active", createdAt: "2026-12-29T10:00:00Z", updatedAt: "2026-12-29T10:00:00Z" }));
  rows.push({ ...rows[0]!, id: "archived", state: "closed", labels: { model: "archived-model" } });
  queries.setQueryData(keys.sessions.list({ project: projectId ?? "" }), rows);
  queries.setQueryDefaults(keys.sessions.lists, { staleTime: Infinity });
  const view = render(<ClientProvider value={{ client, mode: "demo", label: "Filter fixture" }}><QueryClientProvider client={queries}>
    <Harness projectId={projectId} initial={initial} />
  </QueryClientProvider></ClientProvider>);
  fireEvent.click(view.getByRole("button", { name: "Search filters" }));
  await within(document.body).findByRole("dialog", { name: projectId === null ? "Chat filters" : "Project filters" });
  const state = (): SessionFilters => JSON.parse(view.getByLabelText("Filter state").textContent!);
  return { view, state, queries, close: async () => { cleanup(); queries.clear(); } };
}

async function choices(title: string) {
  fireEvent.click(within(document.body).getByRole("combobox", { name: title }));
  return within(await within(document.body).findByRole("dialog", { name: `${title} filter` }));
}

describe("compact session filters", () => {
  test("long scoped lists stay collapsed and searchable, preserve multiple values, and allow deselection", async () => {
    const ui = await open();
    try {
      expect(within(document.body).queryByRole("checkbox", { name: "model-59" })).toBeNull();
      const picker = await choices("Model");
      const search = picker.getByRole("textbox");
      expect(picker.queryByLabelText("archived-model")).toBeNull();
      fireEvent.change(search, { target: { value: "MODEL-59" } });
      expect(picker.getAllByRole("checkbox", { hidden: true }).filter((el) => el.getAttribute("aria-hidden") !== "true")).toHaveLength(1);
      fireEvent.click(picker.getAllByLabelText("model-59").find((el) => el.getAttribute("role") === "checkbox")!);
      fireEvent.change(search, { target: { value: "model-58" } });
      fireEvent.click(picker.getAllByLabelText("model-58").find((el) => el.getAttribute("role") === "checkbox")!);
      expect(ui.state().models).toEqual(["model-59", "model-58"]);
      fireEvent.change(search, { target: { value: "missing" } });
      expect(picker.getByRole("status").textContent).toBe("No matching options");
      fireEvent.change(search, { target: { value: "model-59" } });
      fireEvent.click(picker.getByText("model-59", { selector: "label" }));
      expect(ui.state().models).toEqual(["model-58"]);
    } finally { await ui.close(); }
  });

  test.each([["Status", "statuses", "Working", StatusFilter.Working], ["Agent", "agents", "agent-59", "agent-59"], ["Branch", "branches", "gone-branch", "gone-branch"]] as const)("%s keeps multi-selection and stale choices removable", async (title, key, label, value) => {
    const ui = await open("project-a", { ...NO_FILTERS, [key]: [value] });
    try {
      const picker = await choices(title);
      const option = picker.getByRole("checkbox", { name: label });
      expect(option.getAttribute("aria-checked")).toBe("true");
      fireEvent.click(option);
      expect(ui.state()[key]).toEqual([]);
    } finally { await ui.close(); }
  });

  test("a chosen model remains removable after its last session disappears", async () => {
    const ui = await open(null, { ...NO_FILTERS, models: ["model-59"] });
    try {
      ui.queries.setQueryData(keys.sessions.list({ project: "" }), []);
      const picker = await choices("Model");
      fireEvent.click(picker.getAllByLabelText("model-59").find((el) => el.getAttribute("role") === "checkbox")!);
      expect(ui.state().models).toEqual([]);
    } finally { await ui.close(); }
  });

  test.each([null, "project-a"])("scope %s retains its flags and clear resets filters without resetting label visibility", async (projectId) => {
    const ui = await open(projectId, { ...NO_FILTERS, models: ["gone-model"], updated: UpdatedFilter.Day });
    try {
      const body = within(document.body);
      const flag = projectId === null ? "Only Council chats" : "Only sessions in a worktree";
      expect(body.queryByRole("checkbox", { name: projectId === null ? "Only sessions in a worktree" : "Only Council chats" })).toBeNull();
      if (projectId === null) expect(body.queryByRole("combobox", { name: "Branch" })).toBeNull();
      fireEvent.click(body.getByRole("checkbox", { name: flag }));
      expect(ui.state()[projectId === null ? "councilOnly" : "worktreeOnly"]).toBe(true);
      fireEvent.click(body.getByRole("checkbox", { name: "Show status labels" }));
      await choosePopupOption(body.getByRole("combobox", { name: "Last request" }), "7 days");
      expect(ui.state().updated).toBe(UpdatedFilter.Week);
      fireEvent.click(body.getByRole("button", { name: "Clear filters" }));
      expect(ui.state()).toEqual(NO_FILTERS);
      expect(body.getByRole("checkbox", { name: "Show status labels" }).getAttribute("aria-checked")).toBe("true");
      expect(body.getByRole("button", { name: "Clear filters" }).hasAttribute("disabled")).toBe(true);
    } finally { await ui.close(); }
  });
});
