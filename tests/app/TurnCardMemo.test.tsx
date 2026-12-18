import { afterEach, describe, expect, test } from "bun:test";

// Dom.ts installs happy-dom: it must be evaluated before React DOM and Base UI load (they read `document` at import).
import { cleanup, render, releaseDom } from "./Dom";

import type { AgentClient } from "@agent-harness/client-sdk";
import { ClientProvider } from "@agent-harness/app/client/ClientProvider";
import { QueryClientProvider, createQueryClient } from "@agent-harness/app/client/Query";
import { TurnCard } from "@agent-harness/app/features/chat/TurnCard";
import { resetSessionBusy } from "@agent-harness/app/features/chat/TurnBusy";
import { renderProbe } from "@agent-harness/app/lib/RenderProbe";
import { TurnStage } from "@agent-harness/app/feed/TurnStage";
import type { TurnView } from "@agent-harness/app/feed/TurnView";
import { SlotsProvider } from "@agent-harness/app/slots/Slot";
import { createSlotRegistry } from "@agent-harness/app/slots/Slots";
import { registerBuiltins } from "@agent-harness/app/slots/Builtins";

// A flip of `busy` (send, stop, answer) draws the last card and no older one; the older cards still show their buttons off while a turn runs.

releaseDom();

afterEach(() => {
  cleanup();
  renderProbe.on = null;
  resetSessionBusy();
});

const CARDS = 5;
const turn = (index: number): TurnView => ({
  turnId: `t${index}`,
  state: TurnStage.FinalAnswer,
  live: false,
  userText: "hello",
  userMessages: [{ messageId: null, text: "hello", attachments: [] }],
  attachments: [],
  trigger: null,
  jobId: null,
  delegateResults: [],
  parts: [],
  tools: {},
  streaming: "",
  reasoning: "",
  error: null,
  retrying: null,
  usage: null,
  model: null,
  answerMessageId: `m${index}`,
  userMessageId: `u${index}`,
  separators: [],
  skillLoads: [],
  skillChecks: [],
});
const actions = { onCancel: () => undefined, onRetry: () => undefined, onRegenerate: () => undefined, onEdit: () => undefined, onBranch: () => undefined, onShowTimeline: () => undefined };
const client = { sessions: { turnChanges: { list: async () => ({ turns: [] }) } } } as unknown as AgentClient;
const views = Array.from({ length: CARDS }, (_, index) => turn(index));

const registry = createSlotRegistry();
registerBuiltins(registry);

const page = (busy: boolean) => (
  <ClientProvider value={{ mode: "demo", client, label: "Fake" }}>
    <QueryClientProvider client={createQueryClient()}>
      <SlotsProvider registry={registry}>
        {views.map((view, index) => (
          <TurnCard key={view.turnId} view={view} sessionId="s1" isLast={index === CARDS - 1} busy={busy} actions={actions} />
        ))}
      </SlotsProvider>
    </QueryClientProvider>
  </ClientProvider>
);

const flip = (from: boolean): Map<string, number> => {
  const view = render(page(from));
  const counts = new Map<string, number>();
  renderProbe.on = (name) => counts.set(name, (counts.get(name) ?? 0) + 1);
  view.rerender(page(!from));
  return counts;
};

describe("a flip of busy", () => {
  test.each([
    ["older card", "t0", true, 0],
    ["older card", "t3", false, 0],
    ["last card", `t${CARDS - 1}`, true, 1],
    ["last card", `t${CARDS - 1}`, false, 1],
  ])("%s %s (from busy %p) draws %p times", (_name, turnId, from, expected) => {
    expect(flip(from).get(`turn:${turnId}`) ?? 0).toBe(expected);
  });

  test("the Regenerate button of an older card is off while a turn runs and on again after", () => {
    const view = render(page(false));
    const regenerate = (): HTMLButtonElement => view.getAllByLabelText("Regenerate")[0] as HTMLButtonElement;
    expect(regenerate().disabled).toBe(false);
    view.rerender(page(true));
    expect(regenerate().disabled).toBe(true);
    view.rerender(page(false));
    expect(regenerate().disabled).toBe(false);
  });
});
