import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { act } from "react";

import { cleanup, fireEvent, releaseDom, render, waitFor } from "./Dom";

import type { AgentClient } from "@agent-harness/client-sdk";
import { ClientProvider } from "@agent-harness/app/client/ClientProvider";
import { QueryClientProvider, createQueryClient } from "@agent-harness/app/client/Query";
import { MessageScrollerContent, MessageScrollerItem } from "@agent-harness/app/components/ui/message-scroller";
import { TranscriptScroller } from "@agent-harness/app/features/chat/TranscriptScroller";
import { TurnCard } from "@agent-harness/app/features/chat/TurnCard";
import { resetDrawers } from "@agent-harness/app/features/chat/WorkDrawerState";
import { ANIMATED_PANEL } from "@agent-harness/app/features/chat/WorkDrawer";
import { DRAWER_ANIMATION_MS, holdScrollAnchor, isDrawerTopAboveViewport, workDrawerScrollTop } from "@agent-harness/app/features/chat/WorkDrawerSticky";
import type { ToolView } from "@agent-harness/app/feed/Reducer";
import { TurnStage } from "@agent-harness/app/feed/TurnStage";
import type { TurnView } from "@agent-harness/app/feed/TurnView";


releaseDom();
beforeEach(resetDrawers);
afterEach(cleanup);

const tool = (callId: string): ToolView => ({
  callId,
  toolUseId: callId,
  name: "lookup",
  input: {},
  status: "succeeded",
  output: "ok",
  isError: false,
  askId: null,
  access: null,
  decidedBy: null,
  reason: null,
});

const actions = {
  onCancel: () => undefined,
  onRetry: () => undefined,
  onRegenerate: () => undefined,
  onEdit: () => undefined,
  onBranch: () => undefined,
  onShowTimeline: () => undefined,
};
const client = { sessions: { turnChanges: { list: async () => ({ turns: [] }) } } } as unknown as AgentClient;

const turn = (change: Partial<TurnView> = {}): TurnView => ({
  turnId: "t1",
  state: TurnStage.Running,
  live: true,
  userText: "hello",
  userMessages: [{ messageId: null, text: "hello", attachments: [] }],
  attachments: [],
  trigger: null,
  jobId: null,
  delegateResults: [],
  parts: [
    { kind: "reasoning", text: "step 1" },
    { kind: "tool", callId: "c1" },
    { kind: "text", text: "intermediate note" },
  ],
  tools: { c1: tool("c1") },
  streaming: "",
  reasoning: "",
  error: null,
  retrying: null,
  usage: null,
  model: null,
  answerMessageId: null,
  userMessageId: "u1",
  separators: [],
  startedAt: Date.now() - 12_000,
  endedAt: null,
  ...change,
});

const rectOf = (top: number, height: number): DOMRect =>
  ({ top, bottom: top + height, height, left: 0, right: 400, width: 400, x: 0, y: top, toJSON: () => ({}) }) as DOMRect;

describe("work drawer sticky math", () => {
  test("computes scrollTop aligned below viewport top padding", () => {
    expect(workDrawerScrollTop(-180, 40, 500, 24)).toBe(256);
    expect(workDrawerScrollTop(10, 40, 20, 24)).toBe(0);
  });

  test("detects when the drawer top has scrolled above the viewport padding line", () => {
    expect(isDrawerTopAboveViewport(10, 40, 24)).toBe(true);
    expect(isDrawerTopAboveViewport(63, 40, 24)).toBe(false);
    expect(isDrawerTopAboveViewport(64, 40, 24)).toBe(false);
    expect(isDrawerTopAboveViewport(100, 40, 24)).toBe(false);
  });
});

describe("the scroll anchoring of the transcript during a drawer's open or close", () => {
  const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

  test("is off while the panel animates and on again after", async () => {
    const viewport = document.createElement("div");
    holdScrollAnchor(viewport);
    expect(viewport.style.overflowAnchor).toBe("none");
    await sleep(DRAWER_ANIMATION_MS + 150);
    expect(viewport.style.overflowAnchor).toBe("");
  });

  test("a second toggle inside the hold keeps it off for a full new hold", async () => {
    const viewport = document.createElement("div");
    holdScrollAnchor(viewport);
    await sleep(DRAWER_ANIMATION_MS);
    holdScrollAnchor(viewport);
    await sleep(DRAWER_ANIMATION_MS);
    expect(viewport.style.overflowAnchor).toBe("none");
    await sleep(200);
    expect(viewport.style.overflowAnchor).toBe("");
  });

  test("the panel transition is as long as the hold assumes", () => {
    expect(ANIMATED_PANEL).toContain(`duration-${DRAWER_ANIMATION_MS}`);
  });
});

describe("sticky work drawer behavior", () => {
  async function mount(view: TurnView, initial = { scrollTop: 500, drawerTop: 120, drawerHeight: 600, paddingTop: 24 }) {
    const state = { ...initial, collapsedHeight: 28 };
    const ui = render(
      <ClientProvider value={{ mode: "demo", client, label: "Fake" }}>
        <QueryClientProvider client={createQueryClient()}>
          <TranscriptScroller viewportClassName="pt-6" viewportStyle={{ paddingTop: state.paddingTop }}>
            <MessageScrollerContent>
              <MessageScrollerItem messageId={view.turnId}>
                <TurnCard view={view} sessionId="s1" isLast busy={view.live} actions={actions} />
              </MessageScrollerItem>
            </MessageScrollerContent>
          </TranscriptScroller>
        </QueryClientProvider>
      </ClientProvider>,
    );

    const viewport = ui.container.querySelector<HTMLDivElement>("[data-slot=message-scroller-viewport]")!;
    const drawer = ui.container.querySelector<HTMLElement>("[data-slot=work-drawer]")!;
    const trigger = ui.container.querySelector<HTMLButtonElement>("[data-slot=work-drawer-trigger]")!;

    const scrollCalls: ScrollToOptions[] = [];
    Object.defineProperties(viewport, {
      clientHeight: { configurable: true, get: () => 240 },
      scrollHeight: { configurable: true, get: () => 1400 },
      scrollTop: { configurable: true, get: () => state.scrollTop, set: (value: number) => { state.scrollTop = value; } },
    });
    viewport.getBoundingClientRect = () => rectOf(40, 240);
    viewport.scrollTo = (options?: ScrollToOptions | number) => {
      if (typeof options === "object") {
        scrollCalls.push(options);
        if (options.top !== undefined) state.scrollTop = options.top;
      } else if (typeof options === "number") {
        state.scrollTop = options;
      }
      fireEvent.scroll(viewport);
    };
    drawer.getBoundingClientRect = () => {
      const open = drawer.getAttribute("data-open") === "true";
      const height = open ? state.drawerHeight : state.collapsedHeight;
      return rectOf(state.drawerTop - state.scrollTop, height);
    };
    trigger.getBoundingClientRect = () => rectOf(Math.max(40, state.drawerTop - state.scrollTop), 28);

    await act(async () => {
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    });

    return { ui, viewport, drawer, trigger, state, scrollCalls };
  }

  test("marks the open drawer trigger sticky while scrolled past its top and returns scroll + focus to its top on collapse", async () => {
    const { viewport, drawer, trigger, state, scrollCalls } = await mount(turn(), {
      scrollTop: 0,
      drawerTop: 220,
      drawerHeight: 700,
      paddingTop: 24,
    });

    expect(trigger.getAttribute("data-stuck")).toBe("false");
    expect(trigger.getAttribute("data-header-position")).toBe("flow");

    fireEvent.click(trigger);
    await waitFor(() => expect(drawer.getAttribute("data-open")).toBe("true"));
    expect(trigger.getAttribute("data-stuck")).toBe("true");
    expect(trigger.style.top).toBe("-24px");

    state.scrollTop = 420;
    fireEvent.scroll(viewport);
    await waitFor(() => expect(trigger.getAttribute("data-header-position")).toBe("sticky"));

    scrollCalls.length = 0;
    fireEvent.click(trigger);
    await waitFor(() => expect(drawer.getAttribute("data-open")).toBe("false"));
    expect(trigger.getAttribute("data-stuck")).toBe("false");
    expect(trigger.getAttribute("data-header-position")).toBe("flow");
    expect(scrollCalls).toContainEqual({ top: 156, behavior: "instant" });
    expect(state.scrollTop).toBe(156);
    expect(document.activeElement).toBe(trigger);
  });

  test("collapsing a drawer whose top is already visible does not jump the scroll position", async () => {
    const { drawer, trigger, state, scrollCalls } = await mount(turn(), {
      scrollTop: 50,
      drawerTop: 220,
      drawerHeight: 500,
      paddingTop: 24,
    });

    fireEvent.click(trigger);
    await waitFor(() => expect(drawer.getAttribute("data-open")).toBe("true"));
    expect(trigger.getAttribute("data-header-position")).toBe("flow");

    scrollCalls.length = 0;
    fireEvent.click(trigger);
    await waitFor(() => expect(drawer.getAttribute("data-open")).toBe("false"));
    expect(scrollCalls).toHaveLength(0);
    expect(state.scrollTop).toBe(50);
  });

  test("works the same for a finished Worked for drawer", async () => {
    const { viewport, drawer, trigger, state, scrollCalls } = await mount(
      turn({
        state: TurnStage.FinalAnswer,
        live: false,
        answerMessageId: "m1",
        endedAt: Date.now(),
        parts: [
          { kind: "reasoning", text: "step 1" },
          { kind: "tool", callId: "c1" },
          { kind: "text", text: "final answer" },
        ],
      }),
      { scrollTop: 0, drawerTop: 220, drawerHeight: 700, paddingTop: 24 },
    );

    fireEvent.click(trigger);
    await waitFor(() => expect(drawer.getAttribute("data-open")).toBe("true"));
    state.scrollTop = 420;
    fireEvent.scroll(viewport);
    await waitFor(() => expect(trigger.getAttribute("data-header-position")).toBe("sticky"));

    scrollCalls.length = 0;
    fireEvent.click(trigger);
    await waitFor(() => expect(drawer.getAttribute("data-open")).toBe("false"));
    expect(scrollCalls).toContainEqual({ top: 156, behavior: "instant" });
    expect(document.activeElement).toBe(trigger);
  });
});
