import { afterEach, describe, expect, test } from "bun:test";

import { App } from "@agent-harness/app/App";
import type { Connection } from "@agent-harness/app/connection/Connect";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { demoCatalogue } from "@agent-harness/app/demo/Operations";
import { sharedEndpoints } from "@agent-harness/app/features/operations/Catalogue";
import type { OperationCatalogue } from "@agent-harness/app/features/operations/Catalogue";
import { DECISION_PRESET_LABEL } from "@agent-harness/app/features/operations/Settings";
import { IMPLEMENTED_ENDPOINTS } from "../../packages/core/src/operations/Names";

import { cleanup, fireEvent, render, waitFor, within } from "./Dom";


const catalogue = demoCatalogue() as unknown as OperationCatalogue;
const TITLE_VIEW = "#/settings?tab=types&view=title";
const DECISIONS_VIEW = "#/settings?tab=types&view=decisions";
const OPERATION_AND_PROMPTS = ["operation", "prompts"];
/** Where each operation lives: a tab of its own, except the permission check, which General holds, Summaries holds both summary operations, and Compaction holds the compaction options only: the model and the prompt are set on Summaries. */
const TABS: readonly (readonly [string, string, string, string | null, readonly string[]])[] = [
  ["General", "#/settings?tab=types", "permission", null, OPERATION_AND_PROMPTS],
  ["Memory", "#/settings?tab=types&view=memory", "memory", null, OPERATION_AND_PROMPTS],
  ["Compaction", "#/settings?tab=types&view=compaction", "compaction", "context", ["operation"]],
  ["Summaries", "#/settings?tab=types&view=summaries", "summaries", null, OPERATION_AND_PROMPTS],
  ["Title", TITLE_VIEW, "title", null, OPERATION_AND_PROMPTS],
  ["Decisions", DECISIONS_VIEW, "decisions", null, OPERATION_AND_PROMPTS],
  ["Catalogue", "#/settings?tab=types&view=catalogue", "catalogue", null, OPERATION_AND_PROMPTS],
];

function open(hash: string) {
  const demo = createDemoBackend({ validate: true });
  const connection: Connection = { mode: "demo", client: demo.client, label: "Demo data (in memory)", dispose: () => demo.client.close() };
  window.location.hash = hash;
  return render(<App connection={connection} />);
}

export function operationsTests(): void {
  describe("the operation tabs of the Sessions page", () => {
    afterEach(() => cleanup());

    test.each(TABS)("the %s tab holds the operation card of %s%s, with the parts %j", async (_tab, hash, aspect, operation, expectedParts) => {
      const view = open(hash);
      await waitFor(() => expect(view.container.querySelectorAll("[data-slot=operation-card]").length).toBe(1));
      const card = view.container.querySelector("[data-slot=operation-card]")!;
      expect(card.getAttribute("data-aspect")).toBe(aspect);
      expect(card.getAttribute("data-operation")?.split(".")[1] ?? null).toBe(operation);
      const parts = [...view.container.querySelectorAll("[data-slot=settings-part]")].map((part) => part.getAttribute("data-part"));
      expect(parts.filter((part) => part !== "settings")).toEqual([...expectedParts]);
    });

    test("the toggle changes the view in the address and keeps the other parameters", async () => {
      const view = open("#/settings?tab=types");
      await waitFor(() => view.getByRole("region", { name: "Limits" }));
      fireEvent.click(view.getByRole("button", { name: "Title" }));
      await waitFor(() => expect(window.location.hash).toBe(TITLE_VIEW));
      await waitFor(() => expect(view.container.querySelectorAll("[data-slot=operation-card][data-aspect=title]").length).toBe(1));
      expect(view.queryByRole("region", { name: "Limits" })).toBeNull();
      fireEvent.click(view.getByRole("button", { name: "General" }));
      await waitFor(() => expect(window.location.hash).toBe("#/settings?tab=types"));
      await waitFor(() => view.getByRole("region", { name: "Limits" }));
    });

    test("Run history: the table header is locked, and a click on a run opens its detail", async () => {
      const demo = createDemoBackend({ validate: true });
      await demo.client.sessions.create({ title: "Runs" });
      window.location.hash = TITLE_VIEW;
      const view = render(<App connection={{ mode: "demo", client: demo.client, label: "Demo data (in memory)", dispose: () => demo.client.close() }} />);
      const card = await waitFor(() => {
        const found = view.container.querySelector<HTMLElement>("[data-slot=operation-card]");
        if (found === null) {
          throw new Error("no card yet");
        }
        return found;
      });
      fireEvent.click(within(card).getByRole("button", { name: "Run history" }));
      const table = await waitFor(() => within(document.body).getByRole("table", { name: "Operation runs" }), { timeout: 3000 });
      expect(table.closest("[data-slot=scroll-pages]")!.className).toContain("[data-slot=table-header]_th]:sticky");
      fireEvent.click(await waitFor(() => {
        const cell = table.querySelector<HTMLElement>("tbody tr td:nth-child(3)");
        if (cell === null) {
          throw new Error("no run yet");
        }
        return cell;
      }));
      const dialog = await waitFor(() => {
        const found = document.body.querySelector<HTMLElement>("[data-slot=detail-dialog]");
        if (found === null) {
          throw new Error("no detail yet");
        }
        return found;
      });
      expect(within(dialog).getByText("Attempts")).toBeTruthy();
    });

    test.each(TABS.filter(([, , aspect]) => aspect !== "compaction"))("the %s tab offers only the endpoints its operation allows, and marks those not built", async (_tab, hash, id, operation) => {
      const view = open(hash);
      const card = await waitFor(() => {
        const found = view.container.querySelector<HTMLElement>(`[data-slot=operation-card][data-aspect=${id}]`);
        if (found === null) {
          throw new Error(`no ${id} card yet`);
        }
        return found;
      });
      fireEvent.click(within(card).getAllByRole("button", { name: "Add model" })[0]!);
      fireEvent.click(await waitFor(() => within(card).getByRole("combobox", { name: "Model 1 type" })));
      const offered = (await waitFor(() => within(document.body).getAllByRole("option"))).map((option) => option.textContent);
      const aspect = catalogue.aspects.find((one) => one.id === id)!;
      const allowed = operation === null ? sharedEndpoints(aspect) : aspect.operations.find((one) => one.operation === operation)!.endpoints;
      const word: Record<string, string> = { chat: "Chat", decision: "Quick answer", extraction: "Extract", rerank: "Rerank", embedding: "Embed" };
      expect(offered).toEqual(allowed.map((kind) => { const label = word[kind] ?? kind; return (IMPLEMENTED_ENDPOINTS as readonly string[]).includes(kind) ? label : `${label} (soon)`; }));
    });
    describe("the decision model picker and preset", () => {
      const presetCard = async (view: ReturnType<typeof open>): Promise<HTMLElement> =>
        waitFor(() => {
          const found = [...view.container.querySelectorAll<HTMLElement>("[data-slot=operation-card]")].find((card) => within(card).queryAllByRole("button", { name: DECISION_PRESET_LABEL }).length > 0);
          if (found === undefined) {
            throw new Error("no card offers the preset yet");
          }
          return found;
        });

      test("picking a model in the preset writes the decision chain, then chat", async () => {
        const view = open(DECISIONS_VIEW);
        const card = await presetCard(view);
        fireEvent.click(within(card).getAllByRole("button", { name: DECISION_PRESET_LABEL })[0]!);
        fireEvent.click(await waitFor(() => { const row = document.body.querySelector<HTMLElement>("[data-row]"); if (row === null) throw new Error("no model row yet"); return row; }));
        await waitFor(() => expect([...card.querySelectorAll("[data-slot=executor]")].map((row) => row.getAttribute("data-endpoint"))).toEqual(["decision", "chat"]));
      });
    });
  });
}
