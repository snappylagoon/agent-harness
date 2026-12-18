import { afterEach, beforeEach, describe, expect, test } from "bun:test";

// Dom.ts installs happy-dom: it must be evaluated before React DOM and Base UI load (they read `document` at import).
import { cleanup, fireEvent, render, releaseDom, waitFor, waitUntilGone } from "./Dom";

import type { AgentClient } from "@agent-harness/client-sdk";
import { MessageScrollerProvider } from "@/components/ui/message-scroller";
import { ClientProvider } from "@agent-harness/app/client/ClientProvider";
import { QueryClientProvider, createQueryClient } from "@agent-harness/app/client/Query";
import { railMarksOf } from "@agent-harness/app/features/chat/MessageRail";
import type { RailMark } from "@agent-harness/app/features/chat/MessageRail";
import { MessageRail } from "@agent-harness/app/features/chat/MessageRailView";
import { FINAL_ANCHOR, JumpTarget, SETTLE_FRAMES, TranscriptJumpContext, land, targetOf } from "@agent-harness/app/features/chat/TranscriptJump";
import type { Jump } from "@agent-harness/app/features/chat/TranscriptJump";
import { TurnCard } from "@agent-harness/app/features/chat/TurnCard";
import { resetDrawers } from "@agent-harness/app/features/chat/WorkDrawerState";
import type { ToolView } from "@agent-harness/app/feed/Reducer";
import { TurnStage } from "@agent-harness/app/feed/TurnStage";
import type { TurnView } from "@agent-harness/app/feed/TurnView";

// The message rail in a DOM (docs/APP.md, "Message navigation"): the card opens on a hover and a pick jumps; the assistant jump has one target, outside the
// "Worked for" drawer. What a DOM cannot prove (layout, the pointer crossing from a tick into the card, the scrollbar gap) is checked in a real browser.

releaseDom();
beforeEach(resetDrawers);
afterEach(cleanup);

const tool = (callId: string): ToolView => ({ callId, toolUseId: callId, name: "lookup", input: {}, status: "succeeded", output: "ok", isError: false, askId: null, access: null, decidedBy: null, reason: null });
const view = (change: Partial<TurnView> = {}): TurnView => ({
  turnId: "t1",
  state: TurnStage.FinalAnswer,
  live: false,
  userText: "hello",
  userMessages: [{ messageId: null, text: "hello", attachments: [] }],
  attachments: [],
  trigger: null,
  jobId: null,
  delegateResults: [],
  parts: [
    { kind: "reasoning", text: "weighing it" },
    { kind: "text", text: "First I look around." },
    { kind: "tool", callId: "c1" },
    { kind: "text", text: "All done here." },
  ],
  tools: { c1: tool("c1") },
  streaming: "",
  reasoning: "",
  error: null,
  retrying: null,
  usage: null,
  model: null,
  answerMessageId: "m1",
  userMessageId: "u1",
  separators: [],
  skillLoads: [],
  skillChecks: [],
  startedAt: 1_000,
  endedAt: 77_000,
  ...change,
});
const actions = { onCancel: () => undefined, onRetry: () => undefined, onRegenerate: () => undefined, onEdit: () => undefined, onBranch: () => undefined, onShowTimeline: () => undefined };
const client = { sessions: { turnChanges: { list: async () => ({ turns: [] }) } } } as unknown as AgentClient;

describe("the anchor of the final message", () => {
  const draw = (turn: TurnView) =>
    render(
      <ClientProvider value={{ mode: "demo", client, label: "Fake" }}>
        <QueryClientProvider client={createQueryClient()}>
          <div data-message-id={turn.turnId}>
            <TurnCard view={turn} sessionId="s1" isLast={false} busy={false} actions={actions} />
          </div>
        </QueryClientProvider>
      </ClientProvider>,
    );

  test("the assistant jump lands on the final message, not inside the drawer, even when the drawer is open", () => {
    const { container, getByText } = draw(view());
    fireEvent.click(container.querySelector("[data-slot=work-drawer-trigger]")!);
    expect(getByText("First I look around.")).toBeDefined();
    expect(container.querySelectorAll(`[data-anchor="${FINAL_ANCHOR}"]`)).toHaveLength(1);
    const target = targetOf(container as HTMLElement, { turnId: "t1", target: JumpTarget.Assistant });
    expect(target?.textContent).toBe("All done here.");
    expect(target?.closest("[data-slot=work-drawer-content]")).toBeNull();
    expect(targetOf(container as HTMLElement, { turnId: "t1", target: JumpTarget.User })?.getAttribute("data-message-id")).toBe("t1");
  });

  test("a turn without a final message has no anchor", () => {
    const { container } = draw(view({ parts: [{ kind: "text", text: "Looking." }, { kind: "tool", callId: "c1" }] }));
    expect(targetOf(container as HTMLElement, { turnId: "t1", target: JumpTarget.Assistant })).toBeNull();
  });
});

describe("the rail", () => {
  const turns = [view({ turnId: "a", userText: "First question" }), view({ turnId: "b", userText: "Second question", parts: [{ kind: "text", text: "Second answer." }] }), view({ turnId: "c", userText: "Third question", parts: [] })];
  const jumps: Jump[] = [];
  const revealed: string[] = [];
  beforeEach(() => {
    jumps.length = 0;
    revealed.length = 0;
  });
  const draw = (count = turns.length) =>
    render(
      <MessageScrollerProvider>
        <TranscriptJumpContext.Provider value={{ jumpTo: (jump) => jumps.push(jump), forwardWheel: () => undefined }}>
          <MessageRail marks={railMarksOf(turns.slice(0, count))} inset={0} onReveal={(turnId) => revealed.push(turnId)} />
        </TranscriptJumpContext.Provider>
      </MessageScrollerProvider>,
    );
  const ticks = (): HTMLElement[] => [...document.querySelectorAll<HTMLElement>("[data-slot=message-rail-tick]")];
  const card = (): HTMLElement | null => document.querySelector("[data-slot=message-rail-card]");

  test("the live preview updates independently of stable history marks", async () => {
    const marks = railMarksOf(turns);
    const tree = (liveMark: RailMark | null) => (
      <MessageScrollerProvider>
        <TranscriptJumpContext.Provider value={{ jumpTo: () => undefined, forwardWheel: () => undefined }}>
          <MessageRail marks={marks} liveMark={liveMark} inset={0} onReveal={() => undefined} />
        </TranscriptJumpContext.Provider>
      </MessageScrollerProvider>
    );
    const screen = render(tree(null));
    fireEvent.pointerEnter(ticks()[1]!, { pointerType: "mouse" });
    await waitFor(() => expect(card()?.textContent).toContain("Second answer."));
    screen.rerender(tree({ ...marks[1]!, preview: "Updated live answer" }));
    await waitFor(() => expect(card()?.textContent).toContain("Updated live answer"));
    expect(marks[1]!.preview).toBe("Second answer.");
  });

  test("is one toolbar with a labelled tick per turn and one tab stop; the last turn is current", () => {
    const { getByRole } = draw();
    expect(getByRole("toolbar").getAttribute("aria-orientation")).toBe("vertical");
    expect(ticks().map((tick) => tick.getAttribute("aria-label"))).toEqual(["Turn 1 of 3: First question", "Turn 2 of 3: Second question", "Turn 3 of 3: Third question"]);
    expect(ticks().map((tick) => tick.tabIndex)).toEqual([-1, -1, 0]);
    expect(ticks().map((tick) => tick.getAttribute("aria-current"))).toEqual([null, null, "true"]);
  });

  test("draws nothing for fewer than two marks", () => {
    const { queryByRole } = draw(1);
    expect(queryByRole("toolbar")).toBeNull();
  });

  test("a hover opens the card of that turn; a pick of the Assistant row jumps to it, closes the card and reveals the turn", async () => {
    draw();
    fireEvent.pointerEnter(ticks()[1]!, { pointerType: "mouse" });
    await waitFor(() => expect(card()).not.toBeNull());
    expect(card()!.textContent).toContain("Second question");
    expect(card()!.textContent).toContain("Second answer.");
    fireEvent.click(card()!.querySelector("[data-target=assistant]")!);
    expect(jumps).toEqual([{ turnId: "b", target: JumpTarget.Assistant }]);
    expect(revealed).toEqual(["b"]);
    await waitUntilGone(card);
  });

  test("the row of a turn with no final message is disabled", async () => {
    draw();
    fireEvent.pointerEnter(ticks()[2]!, { pointerType: "mouse" });
    await waitFor(() => expect(card()).not.toBeNull());
    expect((card()!.querySelector("[data-target=assistant]") as HTMLButtonElement).disabled).toBe(true);
    expect((card()!.querySelector("[data-target=user]") as HTMLButtonElement).disabled).toBe(false);
  });

  test("a press on a tick jumps to the You message and opens no card", () => {
    draw();
    fireEvent.click(ticks()[0]!);
    expect(jumps).toEqual([{ turnId: "a", target: JumpTarget.User }]);
    expect(card()).toBeNull();
  });

  test("a touch hover opens nothing", async () => {
    draw();
    fireEvent.pointerEnter(ticks()[0]!, { pointerType: "touch" });
    await new Promise((done) => setTimeout(done, 150));
    expect(card()).toBeNull();
  });

  test("ArrowUp, Home and End move focus over the marks; Alt+ArrowDown opens the card and Escape closes it", async () => {
    const { getByRole } = draw();
    const toolbar = getByRole("toolbar");
    ticks()[2]!.focus();
    fireEvent.keyDown(ticks()[2]!, { key: "ArrowUp" });
    await waitFor(() => expect(document.activeElement).toBe(ticks()[1]));
    fireEvent.keyDown(document.activeElement!, { key: "Home" });
    await waitFor(() => expect(document.activeElement).toBe(ticks()[0]));
    fireEvent.keyDown(document.activeElement!, { key: "End" });
    await waitFor(() => expect(document.activeElement).toBe(ticks()[2]));
    expect(toolbar).toBeDefined();
    fireEvent.keyDown(ticks()[2]!, { key: "ArrowDown", altKey: true });
    await waitFor(() => expect(card()).not.toBeNull());
    await waitFor(() => expect((document.activeElement as HTMLElement).getAttribute("data-target")).toBe("user"));
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    await waitUntilGone(card);
    expect(document.activeElement).toBe(ticks()[2]);
  });
});

describe("the landing of a jump", () => {
  // A viewport whose item sits `top` px below the content start; `top` can move between frames (content-visibility changes the height above).
  const world = (shift: (frame: number) => number) => {
    const viewport = document.createElement("div");
    viewport.style.paddingTop = "24px";
    const item = document.createElement("div");
    item.setAttribute("data-message-id", "t1");
    viewport.append(item);
    document.body.append(viewport);
    let frame = 0;
    viewport.getBoundingClientRect = () => ({ top: 0 }) as DOMRect;
    item.getBoundingClientRect = () => ({ top: 500 + shift(frame) - viewport.scrollTop }) as DOMRect;
    const queue: (() => void)[] = [];
    const run = (): void => {
      frame += 1;
      queue.shift()?.();
    };
    const api = { frame: (callback: () => void) => queue.push(callback), cancelFrame: () => queue.splice(0) };
    return { viewport, item, run, queue, api };
  };
  const jump: Jump = { turnId: "t1", target: JumpTarget.User };

  test("settles on the target even when what is above grows while it lands, then stops", () => {
    const { viewport, run, queue, api } = world((frame) => (frame >= 2 ? 300 : 0));
    land({ viewport, jump, start: () => (viewport.scrollTop = 400), frame: api.frame, cancelFrame: api.cancelFrame });
    while (queue.length > 0) run();
    expect(viewport.scrollTop).toBe(500 + 300 - 24);
  });

  test("gives up after a bounded number of frames", () => {
    const { viewport, run, queue, api } = world((frame) => frame * 50);
    land({ viewport, jump, start: () => undefined, frame: api.frame, cancelFrame: api.cancelFrame });
    let frames = 0;
    while (queue.length > 0) {
      run();
      frames += 1;
    }
    expect(frames).toBeLessThanOrEqual(SETTLE_FRAMES);
  });

  test("a wheel on the viewport cancels it", () => {
    const { viewport, run, queue, api } = world(() => 0);
    land({ viewport, jump, start: () => undefined, frame: api.frame, cancelFrame: api.cancelFrame });
    run();
    const before = viewport.scrollTop;
    fireEvent.wheel(viewport);
    expect(queue).toHaveLength(0);
    expect(viewport.scrollTop).toBe(before);
  });
});
