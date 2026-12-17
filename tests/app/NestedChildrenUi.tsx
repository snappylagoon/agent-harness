import { afterEach, describe, expect, test } from "bun:test";
import axe from "axe-core";
import { DelegateState } from "@agent-harness/client-sdk";

import { ClientProvider } from "@agent-harness/app/client/ClientProvider";
import { createQueryClient, keys, QueryClientProvider } from "@agent-harness/app/client/Query";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { NestedChildren } from "@agent-harness/app/features/sidebar/NestedChildren";

import { cleanup, fireEvent, render, waitFor, within } from "./Dom";

export function nestedChildrenTests(): void {
  afterEach(() => { cleanup(); });

  describe("hierarchy disclosure", () => {
    test("collapse survives refresh and parent rerender, keeps status visible, and expansion restores reachable children", async () => {
      const demo = createDemoBackend({ validate: true });
      const { session } = await demo.client.sessions.create({ title: "Lead" });
      await demo.client.turns.start({ sessionId: session.id, message: "delegate it" });
      await waitFor(async () => expect((await demo.client.sessions.delegates({ sessionId: session.id })).items[0]?.agentState).toBe(DelegateState.Done));
      const queries = createQueryClient();
      const tree = (title: string) => <ClientProvider value={{ client: demo.client, mode: "demo", label: "Demo" }}>
        <QueryClientProvider client={queries}><NestedChildren rootId={session.id} currentId={session.id} title={title} /></QueryClientProvider>
      </ClientProvider>;
      window.location.hash = `#/sessions/${session.id}`;
      const view = render(tree("Lead"));
      const disclosure = await view.findByRole("button", { name: "Collapse 1 sub-agent of Lead" });
      expect(disclosure.getAttribute("aria-expanded")).toBe("true");
      const listId = disclosure.getAttribute("aria-controls")!;
      expect(document.getElementById(listId)?.getAttribute("aria-label")).toBe("Sub-agents");
      fireEvent.click(disclosure);
      expect(window.location.hash).toBe(`#/sessions/${session.id}`);
      expect(disclosure.getAttribute("aria-expanded")).toBe("false");
      expect(view.queryByRole("list", { name: "Sub-agents" })).toBeNull();
      expect(view.container.querySelector("[data-slot=nested-agent]")).toBeNull();
      const icon = view.getByRole("button", { name: "researcher: Done (unseen)" });
      expect(icon.getAttribute("title")).toBe("researcher: Done (unseen)");
      expect(within(icon).getByRole("img", { name: "Done, unseen" })).toBeTruthy();
      fireEvent.click(icon);
      expect(window.location.hash).not.toBe(`#/sessions/${session.id}`);
      window.location.hash = `#/sessions/${session.id}`;
      await queries.invalidateQueries({ queryKey: keys.agents.all });
      view.rerender(tree("Renamed lead"));
      expect(view.getByRole("button", { name: "Expand 1 sub-agent of Renamed lead" }).getAttribute("aria-expanded")).toBe("false");
      fireEvent.click(disclosure);
      const list = view.getByRole("list", { name: "Sub-agents" });
      expect(list.id).toBe(listId);
      expect(within(list).getByRole("button").textContent).toContain("researcher");
      const results = await axe.run(view.container, { runOnly: ["wcag2a", "wcag2aa"] });
      expect(results.violations.map((violation) => violation.id)).toEqual([]);
      queries.clear();
      await demo.client.close();
    });

    test("the strip is one full-width row of the same height open and closed; a press on its blank space toggles it, an agent button does not", async () => {
      const demo = createDemoBackend({ validate: true });
      const { session } = await demo.client.sessions.create({ title: "Lead" });
      await demo.client.turns.start({ sessionId: session.id, message: "delegate it" });
      await waitFor(async () => expect((await demo.client.sessions.delegates({ sessionId: session.id })).items[0]?.agentState).toBe(DelegateState.Done));
      const queries = createQueryClient();
      window.location.hash = `#/sessions/${session.id}`;
      const view = render(<ClientProvider value={{ client: demo.client, mode: "demo", label: "Demo" }}>
        <QueryClientProvider client={queries}><NestedChildren rootId={session.id} currentId={session.id} title="Lead" /></QueryClientProvider>
      </ClientProvider>);
      const chevron = await view.findByRole("button", { name: "Collapse 1 sub-agent of Lead" });
      const strip = view.container.querySelector<HTMLElement>("[data-slot=sub-agent-strip]")!;
      const heightOf = (): string => strip.className.split(" ").filter((name) => name.startsWith("h-") || name.startsWith("mx-")).join(" ");
      const open = heightOf();
      expect(strip.contains(chevron)).toBe(true);
      expect(chevron.className).toContain("ml-auto");
      fireEvent.click(strip);
      expect(chevron.getAttribute("aria-expanded")).toBe("false");
      expect(heightOf()).toBe(open);
      fireEvent.click(view.getByRole("button", { name: "researcher: Done (unseen)" }));
      expect(chevron.getAttribute("aria-expanded")).toBe("false");
      window.location.hash = `#/sessions/${session.id}`;
      fireEvent.click(strip);
      expect(chevron.getAttribute("aria-expanded")).toBe("true");
      queries.clear();
      await demo.client.close();
    });

    test.each(["empty", "loading", "error", "refresh-error"] as const)("%s has no misleading disclosure or count", async (state) => {
      const demo = createDemoBackend({ validate: true });
      const queries = createQueryClient();
      if (state === "refresh-error") {
        queries.setQueryData(keys.agents.of({ sessionId: "lead" }), []);
        await queries.invalidateQueries({ queryKey: keys.agents.all });
      }
      const client = { ...demo.client, sessions: { ...demo.client.sessions, delegates: async () => {
        if (state === "loading") return await new Promise<never>(() => undefined);
        if (state === "error" || state === "refresh-error") throw new Error("Unavailable");
        return { items: [], nextCursor: null };
      } } };
      const view = render(<ClientProvider value={{ client, mode: "demo", label: "Demo" }}>
        <QueryClientProvider client={queries}><NestedChildren rootId="lead" currentId="lead" title="Lead" /></QueryClientProvider>
      </ClientProvider>);
      if (state === "loading") await view.findByRole("status");
      else if (state === "error" || state === "refresh-error") await view.findByRole("alert");
      else await waitFor(() => expect(queries.getQueryState(keys.agents.of({ sessionId: "lead" }))?.status).toBe("success"));
      expect(view.queryByRole("button")).toBeNull();
      expect(view.queryByRole("list")).toBeNull();
      queries.clear();
      await demo.client.close();
    });
  });
}
