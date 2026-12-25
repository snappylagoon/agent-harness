import { afterEach, describe, expect, test } from "bun:test";

import { cleanup, fireEvent, releaseDom, render, waitFor, waitUntilGone, within } from "./Dom";

import { TooltipProvider } from "@agent-harness/app/components/ui/tooltip";
import { ClientProvider } from "@agent-harness/app/client/ClientProvider";
import { QueryClientProvider, createQueryClient } from "@agent-harness/app/client/Query";
import type { Connection } from "@agent-harness/app/connection/Connect";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { DelegateState } from "@agent-harness/client-sdk";
import { AutomationProvider } from "@agent-harness/app/features/automation/AutomationProvider";
import { useMarkSeen } from "@agent-harness/app/features/chat/useMarkSeen";
import { useBusInvalidation } from "@agent-harness/app/features/events/useBusInvalidation";
import { SessionList } from "@agent-harness/app/features/sidebar/SessionList";
import { EventType } from "@agent-harness/event-bus";
import { NeedsYou } from "@agent-harness/app/features/attention/NeedsYou";
import { useAttentionTitle } from "@agent-harness/app/features/attention/useWindowTitle";
import { useAnswer } from "@agent-harness/app/features/approvals/Approvals";
import type { Decision } from "@agent-harness/app/features/approvals/Approvals";
import { resetFlags, setFlag } from "@agent-harness/app/features/settings/Flags";

releaseDom();
afterEach(cleanup);

function Viewer({ sessionId, running = false }: { readonly sessionId: string | null; readonly running?: boolean }) {
  return sessionId === null ? null : <ActiveViewer sessionId={sessionId} running={running} />;
}

function ActiveViewer({ sessionId, running }: { readonly sessionId: string; readonly running: boolean }) {
  useMarkSeen(sessionId, running);
  return null;
}

function HarnessWithQueries({
  connection,
  queries,
  currentId,
  running = false,
}: {
  readonly connection: Connection;
  readonly queries: ReturnType<typeof createQueryClient>;
  readonly currentId: string | null;
  readonly running?: boolean;
}) {
  return (
    <ClientProvider value={connection}>
      <QueryClientProvider client={queries}>
        <TooltipProvider>
          <AutomationProvider>
            <Viewer sessionId={currentId} running={running} />
            <SessionList query="" currentId={currentId} projectId={null} />
          </AutomationProvider>
        </TooltipProvider>
      </QueryClientProvider>
    </ClientProvider>
  );
}

describe("SessionList row indicators", () => {
  test("shows a spinner for working sessions and an indication dot for done unchecked sessions until opened", async () => {
    const demo = createDemoBackend({ validate: true });
    const connection: Connection = { mode: "demo", client: demo.client, label: "Demo", dispose: () => demo.client.close() };
    const alpha = (await demo.client.sessions.create({ title: "Alpha" })).session.id;
    const beta = (await demo.client.sessions.create({ title: "Beta" })).session.id;
    const idle = (await demo.client.sessions.create({ title: "Idle" })).session.id;
    await demo.client.turns.start({ sessionId: alpha, message: "hello" });
    await waitFor(async () => expect((await demo.client.sessions.attention({})).items.find((item) => item.sessionId === alpha)?.tier).toBe("recently_done"));

    const baseAttention = demo.client.sessions.attention.bind(demo.client.sessions);
    demo.client.sessions.attention = async (params) => {
      const result = await baseAttention(params);
      return {
        items: result.items.map((item) => (item.sessionId === beta ? { ...item, tier: "working" as const } : item)),
      };
    };

    const queries = createQueryClient();
    const view = render(<HarnessWithQueries connection={connection} queries={queries} currentId={idle} />);
    const list = await waitFor(() => view.getByRole("list", { name: "Sessions" }));
    const rowOf = (name: string): HTMLLIElement => within(list).getByText(name).closest("li")!;

    await waitFor(() => expect(rowOf("Beta").querySelector("[data-slot=session-working]")).not.toBeNull());
    expect(within(rowOf("Beta")).getByRole("img", { name: "Working" })).toBeTruthy();
    expect(rowOf("Alpha").querySelector("[data-attention-dot=done_unseen]")).not.toBeNull();
    expect(rowOf("Idle").querySelector("[data-slot=session-working]")).toBeNull();
    expect(rowOf("Idle").querySelector("[data-attention-dot=done_unseen]")).toBeNull();

    view.rerender(<HarnessWithQueries connection={connection} queries={queries} currentId={alpha} />);
    await waitUntilGone(() => rowOf("Alpha").querySelector("[data-attention-dot=done_unseen]"));
    await waitFor(async () => expect((await baseAttention({})).items.find((item) => item.sessionId === alpha)?.tier).toBe("idle"));

    view.rerender(<HarnessWithQueries connection={connection} queries={queries} currentId={beta} />);
    expect(rowOf("Alpha").querySelector("[data-attention-dot=done_unseen]")).toBeNull();
    expect(rowOf("Beta").querySelector("[data-slot=session-working]")).not.toBeNull();
  });

  test("keeps the drawn rows when a later page fails, and Retry reads again", async () => {
    const demo = createDemoBackend({ validate: true });
    const connection: Connection = { mode: "demo", client: demo.client, label: "Demo", dispose: () => demo.client.close() };
    await demo.client.sessions.create({ title: "Alpha" });
    const base = demo.client.sessions.list.bind(demo.client.sessions);
    let broken = true;
    demo.client.sessions.list = async (params) => {
      if (params?.cursor !== undefined) throw new Error("page two failed");
      return { ...(await base(params)), nextCursor: broken ? "c1" : null };
    };
    const queries = createQueryClient();
    queries.setDefaultOptions({ queries: { retry: false } });

    const view = render(<HarnessWithQueries connection={connection} queries={queries} currentId={null} />);
    const retry = await waitFor(() => view.getByRole("button", { name: "Retry" }));
    expect(view.getByText("Alpha")).toBeTruthy();

    broken = false;
    fireEvent.click(retry);
    await waitUntilGone(() => view.queryByRole("button", { name: "Retry" }));
    expect(view.getByText("Alpha")).toBeTruthy();
  });

  test("shows the working status indicator for a parent while one of its sub-agents is working", async () => {
    const demo = createDemoBackend({ validate: true });
    const connection: Connection = { mode: "demo", client: demo.client, label: "Demo", dispose: () => demo.client.close() };
    const lead = (await demo.client.sessions.create({ title: "Lead" })).session.id;
    const baseDelegates = demo.client.sessions.delegates.bind(demo.client.sessions);
    await demo.client.turns.start({ sessionId: lead, message: "delegate a crew hold" });
    const agents = await baseDelegates({ sessionId: lead });
    expect(agents.items.some((item) => item.agentState === DelegateState.Working || item.agentState === DelegateState.Unknown)).toBe(true);

    const queries = createQueryClient();
    const baseAttention = demo.client.sessions.attention.bind(demo.client.sessions);
    demo.client.sessions.attention = async (params) => {
      const result = await baseAttention(params);
      return { items: result.items.map((item) => item.sessionId === lead ? { ...item, tier: "idle" as const } : item) };
    };
    const view = render(<HarnessWithQueries connection={connection} queries={queries} currentId={null} />);
    const list = await waitFor(() => view.getByRole("list", { name: "Sessions" }));
    const leadLi = within(list).getByText("Lead").closest("li")!;
    const status = await waitFor(() => leadLi.querySelector<HTMLElement>('[data-slot="session-status"][data-status="working"]'), { timeout: 3000 });
    expect(status).not.toBeNull();
    expect(status!.getAttribute("aria-label")).toBe("Working");
    expect(status!.querySelector("[data-slot=session-working]")).not.toBeNull();
    expect(leadLi.querySelector("[data-slot=sub-agent-strip]")).not.toBeNull();
  });

  test("finishing a live turn while the session is open leaves no status indicator after switching away", async () => {
    const demo = createDemoBackend({ validate: true });
    const connection: Connection = { mode: "demo", client: demo.client, label: "Demo", dispose: () => demo.client.close() };
    const alpha = (await demo.client.sessions.create({ title: "Alpha" })).session.id;
    const other = (await demo.client.sessions.create({ title: "Other" })).session.id;

    const queries = createQueryClient();
    const view = render(<HarnessWithQueries connection={connection} queries={queries} currentId={alpha} running={true} />);
    const list = await waitFor(() => view.getByRole("list", { name: "Sessions" }));
    const rowOf = (name: string): HTMLLIElement => within(list).getByText(name).closest("li")!;

    await demo.client.turns.start({ sessionId: alpha, message: "hello" });
    await waitFor(async () => expect((await demo.client.sessions.attention({})).items.find((item) => item.sessionId === alpha)?.tier).toBe("recently_done"));
    view.rerender(<HarnessWithQueries connection={connection} queries={queries} currentId={alpha} running={false} />);
    await waitFor(async () => expect((await demo.client.sessions.attention({})).items.find((item) => item.sessionId === alpha)?.tier).toBe("idle"));

    view.rerender(<HarnessWithQueries connection={connection} queries={queries} currentId={other} running={false} />);
    expect(rowOf("Alpha").querySelectorAll('[data-slot="session-status"]')).toHaveLength(0);
  });

  test("keeps the sub-agent toggle visible for any session with sub-agents and wraps the whole section in one hover/active container", async () => {
    const demo = createDemoBackend({ validate: true });
    const connection: Connection = { mode: "demo", client: demo.client, label: "Demo", dispose: () => demo.client.close() };
    const lead = (await demo.client.sessions.create({ title: "Lead" })).session.id;
    const other = (await demo.client.sessions.create({ title: "Other" })).session.id;
    await demo.client.turns.start({ sessionId: lead, message: "delegate it" });
    await waitFor(async () => expect((await demo.client.sessions.delegates({ sessionId: lead })).items.length).toBe(1));

    const queries = createQueryClient();
    const view = render(<HarnessWithQueries connection={connection} queries={queries} currentId={other} />);
    const list = await waitFor(() => view.getByRole("list", { name: "Sessions" }));
    const leadLi = within(list).getByText("Lead").closest("li")!;
    const otherLi = within(list).getByText("Other").closest("li")!;

    const toggle = await waitFor(() => within(leadLi).getByRole("button", { name: "Expand 1 sub-agent of Lead" }));
    expect(toggle.getAttribute("data-slot")).toBe("sub-agent-toggle");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(toggle.closest("[data-slot=sub-agent-strip]")).not.toBeNull();

    const section = leadLi.querySelector<HTMLElement>("[data-slot=session-section]")!;
    const strip = leadLi.querySelector<HTMLElement>("[data-slot=sub-agent-strip]")!;
    expect(section).not.toBeNull();
    expect(strip).not.toBeNull();
    expect(strip.contains(toggle)).toBe(true);
    expect(section.contains(strip)).toBe(true);
    expect(section.className.split(" ")).toContain("hover:bg-sidebar-accent/50");
    expect(section.className.split(" ")).toContain("has-[[aria-current=page]]:bg-sidebar-accent");

    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    const subList = within(leadLi).getByRole("list", { name: "Sub-agents" });
    expect(section.contains(subList)).toBe(true);

    expect(otherLi.querySelector("[data-slot=sub-agent-toggle]")).toBeNull();
    expect(otherLi.querySelector("[data-slot=sub-agent-strip]")).toBeNull();
  });

  test("returns to the working spinner as soon as a held approval is answered and the turn resumes", async () => {
    function BusHarness({ connection, queries, currentId }: { readonly connection: Connection; readonly queries: ReturnType<typeof createQueryClient>; readonly currentId: string | null }) {
      return (
        <ClientProvider value={connection}>
          <QueryClientProvider client={queries}>
            <BusMount />
            <TooltipProvider>
              <AutomationProvider>
                <SessionList query="" currentId={currentId} projectId={null} />
              </AutomationProvider>
            </TooltipProvider>
          </QueryClientProvider>
        </ClientProvider>
      );
    }
    function BusMount() {
      useBusInvalidation();
      return null;
    }

    const demo = createDemoBackend({ validate: true, delayMs: 80 });
    const connection: Connection = { mode: "demo", client: demo.client, label: "Demo", dispose: () => demo.client.close() };
    const alpha = (await demo.client.sessions.create({ title: "Alpha" })).session.id;
    const other = (await demo.client.sessions.create({ title: "Other" })).session.id;

    const queries = createQueryClient();
    const view = render(<BusHarness connection={connection} queries={queries} currentId={other} />);
    const list = await waitFor(() => view.getByRole("list", { name: "Sessions" }));
    const rowOf = (name: string): HTMLLIElement => within(list).getByText(name).closest("li")!;

    await demo.client.turns.start({ sessionId: alpha, message: "please approve saving a note" });
    const waiting = await waitFor(async () => {
      const items = (await demo.client.approvals.waiting({})).items.filter((item) => item.sessionId === alpha);
      expect(items.length).toBe(1);
      return items[0]!;
    });
    await waitFor(() => expect(within(rowOf("Alpha")).getByText("Needs approval")).toBeTruthy());
    expect(rowOf("Alpha").querySelector("[data-slot=session-working]")).toBeNull();

    await demo.client.approvals.answer({ sessionId: alpha, askId: waiting.askId, approved: true });
    await waitFor(() => expect(rowOf("Alpha").querySelector("[data-slot=session-working]")).not.toBeNull(), { timeout: 3000 });
  });
});

describe("answering a held ask clears every Needs you surface", () => {
  function Surfaces({ connection, queries, currentId }: { readonly connection: Connection; readonly queries: ReturnType<typeof createQueryClient>; readonly currentId: string | null }) {
    return (
      <ClientProvider value={connection}>
        <QueryClientProvider client={queries}>
          <BusAndTitle />
          <TooltipProvider>
            <AutomationProvider>
              <NeedsYou />
              <SessionList query="" currentId={currentId} projectId={null} />
              <AnswerButton />
            </AutomationProvider>
          </TooltipProvider>
        </QueryClientProvider>
      </ClientProvider>
    );
  }
  function BusAndTitle() {
    useBusInvalidation();
    useAttentionTitle("Harness");
    return null;
  }
  const answering: { decision: Decision | null } = { decision: null };
  function AnswerButton() {
    const answer = useAnswer();
    return <button type="button" onClick={() => answer.mutate(answering.decision!)}>answer now</button>;
  }

  async function held() {
    const demo = createDemoBackend({ validate: true, delayMs: 20 });
    const connection: Connection = { mode: "demo", client: demo.client, label: "Demo", dispose: () => demo.client.close() };
    const alpha = (await demo.client.sessions.create({ title: "Alpha" })).session.id;
    const other = (await demo.client.sessions.create({ title: "Other" })).session.id;
    await demo.client.turns.start({ sessionId: alpha, message: "please approve saving a note" });
    const item = await waitFor(async () => {
      const items = (await demo.client.approvals.waiting({})).items.filter((one) => one.sessionId === alpha);
      expect(items.length).toBe(1);
      return items[0]!;
    });
    answering.decision = { sessionId: alpha, askId: item.askId, approved: true };
    const baseWaiting = demo.client.approvals.waiting.bind(demo.client.approvals);
    const state = { resolved: false };
    demo.client.approvals.waiting = async (params) => {
      const result = await baseWaiting(params);
      return state.resolved ? { ...result, items: result.items.filter((one) => one.sessionId !== alpha) } : result;
    };
    return { demo, connection, alpha, other, state };
  }

  const visible = (view: ReturnType<typeof render>) => ({
    needsYou: view.container.ownerDocument.querySelector("[data-needs-you]") !== null,
    shield: view.container.ownerDocument.querySelector("[data-needs-you-session]") !== null,
    dot: view.container.ownerDocument.querySelector("[data-attention-dot=needs_you]") !== null,
    title: document.title,
  });

  test("only turn.started (no approval.settled) clears the list, the row dot and the window title", async () => {
    setFlag("dockEnabled", true);
    try {
      const { demo, connection, state, other } = await held();
      const queries = createQueryClient();
      const view = render(<Surfaces connection={connection} queries={queries} currentId={other} />);
      await waitFor(() => expect(visible(view)).toEqual({ needsYou: true, shield: true, dot: true, title: "(1) Harness" }));

      await new Promise((resolve) => setTimeout(resolve, 700));
      expect(visible(view).needsYou).toBe(true);
      state.resolved = true;
      await demo.bus.publish({ type: EventType.TurnStarted, source: "host", subject: answering.decision!.sessionId, data: { session_id: answering.decision!.sessionId } });
      await waitFor(() => expect(visible(view)).toEqual({ needsYou: false, shield: false, dot: false, title: "Harness" }), { timeout: 3000 });
    } finally {
      resetFlags();
    }
  });

  test("answering removes the ask at once and puts it back when the answer is rejected", async () => {
    setFlag("dockEnabled", true);
    try {
      const { demo, connection, other } = await held();
      let reject: (error: Error) => void = () => undefined;
      demo.client.approvals.answer = () => new Promise((_resolve, fail) => { reject = fail; });
      const queries = createQueryClient();
      const view = render(<Surfaces connection={connection} queries={queries} currentId={other} />);
      await waitFor(() => expect(visible(view).needsYou).toBe(true));

      fireEvent.click(view.getByText("answer now"));
      await waitFor(() => expect(visible(view)).toEqual({ needsYou: false, shield: false, dot: false, title: "Harness" }));

      reject(new Error("nope"));
      await waitFor(() => expect(visible(view)).toEqual({ needsYou: true, shield: true, dot: true, title: "(1) Harness" }), { timeout: 3000 });
    } finally {
      resetFlags();
    }
  });
});
