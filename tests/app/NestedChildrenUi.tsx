import { afterEach, describe, expect, test } from "bun:test";
import axe from "axe-core";
import { DelegateState } from "@agent-harness/client-sdk";

import { ClientProvider } from "@agent-harness/app/client/ClientProvider";
import { createQueryClient, keys, QueryClientProvider } from "@agent-harness/app/client/Query";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { DisclosureChoice, DisclosureEventKind, disclosureTransition } from "@agent-harness/app/features/sidebar/Disclosure";
import type { DisclosureEvent } from "@agent-harness/app/features/sidebar/Disclosure";
import { NestedChildren, useNestedDisclosure } from "@agent-harness/app/features/sidebar/NestedChildren";

import { cleanup, fireEvent, render, waitFor, within } from "./Dom";

import { useSessionActivity } from "@agent-harness/app/features/activity/useActivity";

function Disclosure({ rootId, currentId, title }: { rootId: string; currentId: string | null; title: string }) {
  const disclosure = useNestedDisclosure(rootId);
  const activity = useSessionActivity();
  return (
    <>
      <NestedChildren rootId={rootId} currentId={currentId} title={title} disclosure={disclosure} activity={activity} />
    </>
  );
}

export function nestedChildrenTests(): void {
  afterEach(() => { cleanup(); });

  describe("hierarchy disclosure", () => {
    const { Default, Expanded, Collapsed } = DisclosureChoice;
    const { Toggled, Pressed, SelectionChanged } = DisclosureEventKind;
    test.each<[string, DisclosureChoice, string | null, DisclosureEvent, DisclosureChoice]>([
      ["a toggle from the expanded default collapses", Default, "a", { kind: Toggled, byDefault: true }, Collapsed],
      ["a toggle from the collapsed default expands", Default, null, { kind: Toggled, byDefault: false }, Expanded],
      ["a press clears a collapse", Collapsed, "a", { kind: Pressed }, Default],
      ["a newly selected tree clears a collapse", Collapsed, null, { kind: SelectionChanged, selected: "a" }, Default],
      ["another session of the tree clears a collapse", Collapsed, "a", { kind: SelectionChanged, selected: "b" }, Default],
      ["the same selection keeps a collapse", Collapsed, "a", { kind: SelectionChanged, selected: "a" }, Collapsed],
      ["a focused non-chat tab keeps the choice", Collapsed, "a", { kind: SelectionChanged, selected: undefined }, Collapsed],
      ["leaving the tree keeps the choice", Expanded, "a", { kind: SelectionChanged, selected: null }, Expanded],
    ])("%s", (_name, choice, selected, event, expected) => {
      expect(disclosureTransition({ choice, selected }, event).choice).toBe(expected);
    });

    test("collapse survives refresh and parent rerender, keeps status visible, and expansion restores reachable children", async () => {
      const demo = createDemoBackend({ validate: true });
      const { session } = await demo.client.sessions.create({ title: "Lead" });
      await demo.client.turns.start({ sessionId: session.id, message: "delegate it" });
      await waitFor(async () => expect((await demo.client.sessions.subagents({ sessionId: session.id })).items[0]?.agentState).toBe(DelegateState.Done));
      const queries = createQueryClient();
      const tree = (title: string) => <ClientProvider value={{ client: demo.client, mode: "demo", label: "Demo" }}>
        <QueryClientProvider client={queries}><Disclosure rootId={session.id} currentId={session.id} title={title} /></QueryClientProvider>
      </ClientProvider>;
      window.location.hash = `#/sessions/${session.id}`;
      const view = render(tree("Lead"));
      const disclosure = await view.findByRole("button", { name: "Collapse 1 subagent of Lead" });
      expect(disclosure.getAttribute("data-slot")).toBe("subagent-toggle");
      expect(disclosure.closest("[data-slot=subagent-strip]")).not.toBeNull();
      expect(disclosure.getAttribute("aria-expanded")).toBe("true");
      const listId = disclosure.getAttribute("aria-controls")!;
      expect(document.getElementById(listId)?.getAttribute("aria-label")).toBe("Subagents");
      const strip = view.container.querySelector<HTMLElement>("[data-slot=subagent-strip]")!;
      expect(strip.contains(disclosure)).toBe(true);
      expect(within(strip).getByRole("button", { name: "researcher: Done (unseen)" })).toBeTruthy();
      fireEvent.click(disclosure);
      expect(window.location.hash).toBe(`#/sessions/${session.id}`);
      expect(disclosure.getAttribute("aria-expanded")).toBe("false");
      expect(strip.getAttribute("data-expanded")).toBe("false");
      expect(view.queryByRole("list", { name: "Subagents" })).toBeNull();
      expect(view.container.querySelector("[data-slot=nested-agent]")).toBeNull();
      const icon = view.getByRole("button", { name: "researcher: Done (unseen)" });
      expect(within(icon).getByRole("img", { name: "Done, unseen" })).toBeTruthy();
      fireEvent.click(icon);
      expect(window.location.hash).not.toBe(`#/sessions/${session.id}`);
      expect(disclosure.getAttribute("aria-expanded")).toBe("false");
      window.location.hash = `#/sessions/${session.id}`;
      await queries.invalidateQueries({ queryKey: keys.subagents.all });
      view.rerender(tree("Renamed lead"));
      expect(view.getByRole("button", { name: "Expand 1 subagent of Renamed lead" }).getAttribute("aria-expanded")).toBe("false");
      expect(view.container.querySelector("[data-slot=nested-agent]")).toBeNull();
      fireEvent.click(disclosure);
      expect(disclosure.getAttribute("aria-expanded")).toBe("true");
      const list = view.getByRole("list", { name: "Subagents" });
      expect(list.id).toBe(listId);
      expect(list.className.split(" ")).toContain("ml-3");
      expect(within(list).getByRole("button").textContent).toContain("researcher");
      const results = await axe.run(view.container, { runOnly: ["wcag2a", "wcag2aa"] });
      expect(results.violations.map((violation) => violation.id)).toEqual([]);
      queries.clear();
      await demo.client.close();
    });

    test("a nested sidebar row shows the delegate's model icon without the full model name", async () => {
      const demo = createDemoBackend({ validate: true });
      const { session } = await demo.client.sessions.create({ title: "Lead" });
      await demo.client.turns.start({ sessionId: session.id, message: "delegate it" });
      const queries = createQueryClient();
      try {
        await waitFor(async () => expect((await demo.client.sessions.subagents({ sessionId: session.id })).items[0]?.agentState).toBe(DelegateState.Done));
        const { items } = await demo.client.sessions.subagents({ sessionId: session.id });
        const model = items[0]!.model!;
        expect(model).toBeTruthy();
        const view = render(<ClientProvider value={{ client: demo.client, mode: "demo", label: "Demo" }}>
          <QueryClientProvider client={queries}><Disclosure rootId={session.id} currentId={session.id} title="Lead" /></QueryClientProvider>
        </ClientProvider>);
        const list = await view.findByRole("list", { name: "Subagents" });
        const markTrigger = list.querySelector<HTMLElement>(`[aria-label="${model}"]`)!;
        expect(markTrigger).not.toBeNull();
        expect(markTrigger.getAttribute("data-slot")).toBe("tooltip-trigger");
        expect(markTrigger.querySelector("[data-ai-mark]")).not.toBeNull();
        expect(within(list).queryByText(model)).toBeNull();
      } finally {
        cleanup();
        queries.clear();
        await demo.client.close();
      }
    });

    test("the strip is one full-width info row of the same height open and closed, holding the toggle at its end; a press on its blank space toggles, an agent button does not", async () => {
      const demo = createDemoBackend({ validate: true });
      const { session } = await demo.client.sessions.create({ title: "Lead" });
      await demo.client.turns.start({ sessionId: session.id, message: "delegate it" });
      await waitFor(async () => expect((await demo.client.sessions.subagents({ sessionId: session.id })).items[0]?.agentState).toBe(DelegateState.Done));
      const queries = createQueryClient();
      window.location.hash = `#/sessions/${session.id}`;
      const view = render(<ClientProvider value={{ client: demo.client, mode: "demo", label: "Demo" }}>
        <QueryClientProvider client={queries}><Disclosure rootId={session.id} currentId={session.id} title="Lead" /></QueryClientProvider>
      </ClientProvider>);
      const chevron = await view.findByRole("button", { name: "Collapse 1 subagent of Lead" });
      const strip = view.container.querySelector<HTMLElement>("[data-slot=subagent-strip]")!;
      const heightOf = (): string => strip.className.split(" ").filter((name) => name.startsWith("h-")).join(" ");
      const open = heightOf();
      expect(strip.className.split(" ").some((name) => name === "border" || name.startsWith("border-") || name.startsWith("px-") || name.startsWith("mx-"))).toBe(false);
      expect(chevron.getAttribute("data-slot")).toBe("subagent-toggle");
      expect(strip.contains(chevron)).toBe(true);
      expect(within(strip).getByRole("button", { name: "researcher: Done (unseen)" })).toBeTruthy();
      fireEvent.click(strip);
      expect(chevron.getAttribute("aria-expanded")).toBe("false");
      expect(strip.getAttribute("data-expanded")).toBe("false");
      expect(view.queryByRole("list", { name: "Subagents" })).toBeNull();
      expect(heightOf()).toBe(open);
      expect(within(strip).getByRole("button", { name: "researcher: Done (unseen)" })).toBeTruthy();
      fireEvent.click(view.getByRole("button", { name: "researcher: Done (unseen)" }));
      expect(chevron.getAttribute("aria-expanded")).toBe("false");
      window.location.hash = `#/sessions/${session.id}`;
      fireEvent.click(strip);
      expect(chevron.getAttribute("aria-expanded")).toBe("true");
      expect(view.getByRole("list", { name: "Subagents" })).toBeTruthy();
      queries.clear();
      await demo.client.close();
    });

    test.each(["empty", "loading", "error", "refresh-error"] as const)("%s has no misleading disclosure or count", async (state) => {
      const demo = createDemoBackend({ validate: true });
      const queries = createQueryClient();
      if (state === "refresh-error") {
        queries.setQueryData(keys.subagents.of({ sessionId: "lead" }), []);
        await queries.invalidateQueries({ queryKey: keys.subagents.all });
      }
      const client = { ...demo.client, sessions: { ...demo.client.sessions, delegates: async () => {
        if (state === "loading") return await new Promise<never>(() => undefined);
        if (state === "error" || state === "refresh-error") throw new Error("Unavailable");
        return { items: [], nextCursor: null };
      } } };
      const view = render(<ClientProvider value={{ client, mode: "demo", label: "Demo" }}>
        <QueryClientProvider client={queries}><Disclosure rootId="lead" currentId="lead" title="Lead" /></QueryClientProvider>
      </ClientProvider>);
      if (state === "loading") await view.findByRole("status");
      else if (state === "error" || state === "refresh-error") await view.findByRole("alert");
      else await waitFor(() => expect(queries.getQueryState(keys.subagents.of({ sessionId: "lead" }))?.status).toBe("success"));
      expect(view.container.querySelector("[data-slot=subagent-toggle]")).toBeNull();
      expect(view.queryByRole("button", { name: /subagent of/ })).toBeNull();
      expect(view.queryByRole("list")).toBeNull();
      queries.clear();
      await demo.client.close();
    });

    test("the root row's disclosure state is one read and one state: the toggle and the strip stay in sync, and a refresh error keeps the known children with the toggle", async () => {
      const demo = createDemoBackend({ validate: true });
      const { session } = await demo.client.sessions.create({ title: "Lead" });
      await demo.client.turns.start({ sessionId: session.id, message: "delegate it" });
      await waitFor(async () => expect((await demo.client.sessions.subagents({ sessionId: session.id })).items[0]?.agentState).toBe(DelegateState.Done));
      let reads = 0;
      const client = { ...demo.client, sessions: { ...demo.client.sessions, delegates: async (scope?: { sessionId?: string; projectId?: string }) => { reads += 1; return await demo.client.sessions.subagents({ ...(scope?.sessionId === undefined ? {} : { sessionId: scope.sessionId }), ...(scope?.projectId === undefined ? {} : { projectId: scope.projectId }) }); } } };
      const queries = createQueryClient();
      window.location.hash = `#/sessions/${session.id}`;
      const view = render(<ClientProvider value={{ client, mode: "demo", label: "Demo" }}>
        <QueryClientProvider client={queries}><Disclosure rootId={session.id} currentId={session.id} title="Lead" /></QueryClientProvider>
      </ClientProvider>);
      const toggle = await view.findByRole("button", { name: "Collapse 1 subagent of Lead" });
      expect(reads).toBe(1);
      fireEvent.click(toggle);
      const ids = queries.getQueryCache().findAll({ queryKey: keys.subagents.all }).map((query) => query.queryKey);
      expect(ids).toEqual([keys.subagents.of({ sessionId: session.id })]);
      await queries.refetchQueries({ queryKey: keys.subagents.all });
      expect(reads).toBe(2);
      const failing = { ...client, sessions: { ...client.sessions, delegates: async () => { throw new Error("Unavailable"); } } };
      view.rerender(<ClientProvider value={{ client: failing, mode: "demo", label: "Demo" }}>
        <QueryClientProvider client={queries}><Disclosure rootId={session.id} currentId={session.id} title="Lead" /></QueryClientProvider>
      </ClientProvider>);
      await queries.refetchQueries({ queryKey: keys.subagents.all });
      await view.findByRole("alert");
      const after = view.getByRole("button", { name: "Expand 1 subagent of Lead" });
      expect(after.getAttribute("data-slot")).toBe("subagent-toggle");
      expect(after.getAttribute("aria-expanded")).toBe("false");
      fireEvent.click(after);
      expect(view.getByRole("list", { name: "Subagents" })).toBeTruthy();
      queries.clear();
      await demo.client.close();
    });
  });
}
