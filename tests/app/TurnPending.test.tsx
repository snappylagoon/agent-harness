import { afterEach, describe, expect, test } from "bun:test";

import { cleanup, fireEvent, render, releaseDom } from "./Dom";

import type { AgentClient } from "@agent-harness/client-sdk";
import { ClientProvider } from "@agent-harness/app/client/ClientProvider";
import { QueryClientProvider, createQueryClient } from "@agent-harness/app/client/Query";
import { TurnCard } from "@agent-harness/app/features/chat/TurnCard";
import { resetDrawers } from "@agent-harness/app/features/chat/WorkDrawerState";
import { TurnStage } from "@agent-harness/app/feed/TurnStage";
import type { TurnView } from "@agent-harness/app/feed/TurnView";


releaseDom();

afterEach(() => {
  cleanup();
  resetDrawers();
});

const view = (change: Partial<TurnView>): TurnView => ({
  turnId: "t1",
  state: TurnStage.Running,
  live: true,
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
  answerMessageId: null,
  userMessageId: null,
  separators: [],
  skillLoads: [],
  skillChecks: [],
  ...change,
});
const actions = { onCancel: () => undefined, onRetry: () => undefined, onRegenerate: () => undefined, onEdit: () => undefined, onBranch: () => undefined, onShowTimeline: () => undefined };

const client = { sessions: { turnChanges: { list: async () => ({ turns: [] }) } } } as unknown as AgentClient;

const draw = (change: Partial<TurnView>) =>
  render(
    <ClientProvider value={{ mode: "demo", client, label: "Fake" }}>
      <QueryClientProvider client={createQueryClient()}>
        <TurnCard view={view(change)} sessionId="s1" isLast busy actions={actions} />
      </QueryClientProvider>
    </ClientProvider>,
  ).container;

describe("the pending turn", () => {
  test("the footer shows no spinner and no badge", () => {
    const container = draw({});
    expect(container.querySelector("[data-slot=message-footer] [data-slot=turn-spinner]")).toBeNull();
    expect(container.querySelector("[data-slot=turn-state]")).toBeNull();
  });

  test.each([
    ["no output", {}],
    ["streamed text", { streaming: "Hel" }],
    ["reasoning", { reasoning: "thinking" }],
    ["a text part", { parts: [{ kind: "text", text: "Hi" }] as TurnView["parts"] }],
  ] as const)("the spinner appears on expansion with %s", (_name, change) => {
    const container = draw(change);
    expect(container.querySelector("[data-slot=turn-spinner]")).toBeNull();
    fireEvent.click(container.querySelector("[data-slot=work-drawer-trigger]")!);
    expect(container.querySelector("[data-slot=work-drawer-content] [data-slot=turn-spinner]")).not.toBeNull();
  });

  test("the spinner is gone while the turn waits for a person", () => {
    expect(draw({ state: TurnStage.AwaitingApproval }).querySelector("[data-slot=turn-spinner]")).toBeNull();
  });

  test("an answered turn has no spinner", () => {
    expect(draw({ state: TurnStage.FinalAnswer, live: false }).querySelector("[data-slot=turn-spinner]")).toBeNull();
  });
});

