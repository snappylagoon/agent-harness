import { afterEach, describe, expect, test } from "bun:test";

import { ClientProvider } from "@agent-harness/app/client/ClientProvider";
import { QueryClientProvider, createQueryClient } from "@agent-harness/app/client/Query";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { TurnMessages } from "@agent-harness/app/features/chat/TurnMessages";
import { FeedKind } from "@agent-harness/app/feed/Kinds";
import { emptyLiveTurn, reduceFeed } from "@agent-harness/app/feed/Reducer";
import { viewOfLive, viewOfTranscript } from "@agent-harness/app/feed/TurnView";
import type { TranscriptTurn } from "@agent-harness/app/feed/TurnView";

import { cleanup, render } from "./Dom";

afterEach(cleanup);

// A turn is drawn in the order it happened: the person's message, the model's reasoning, its text and tool calls, a message the person sent while it worked (a steer),
// a sub-agent's report. Stored and live give the same parts.
const text = (role: string, said: string) => ({ role, content: [{ kind: "text", text: said }] });
const thinking = (thought: string, rest: unknown[]) => ({ role: "assistant", content: [{ kind: "reasoning", text: thought }, ...rest] });
const turn = (messages: readonly unknown[]): TranscriptTurn =>
  ({
    turn: { id: "t1", state: "running", inputTokens: 0, outputTokens: 0, costUsd: null },
    messages: messages.map((message, at) => ({ id: `m${at}`, sequence: at, message })),
    toolCalls: [],
    separators: [],
  }) as unknown as TranscriptTurn;
const toolUse = { role: "assistant", content: [{ kind: "tool_use", toolUseId: "u1", name: "bash", input: { command: "bun test" } }] };
const toolResult = { role: "tool", content: [{ kind: "tool_result", toolUseId: "u1", output: "ok" }] };
const report = '<delegate_result job="j1" session="s1" status="done">\nAll green.\n</delegate_result>';

const MESSAGES = [
  text("user", "brief"),
  thinking("plan the run", [{ kind: "text", text: "Starting." }]),
  toolUse,
  toolResult,
  text("user", "How is the progress?"),
  thinking("answer briefly", [{ kind: "text", text: "Tests are running." }]),
  text("user", report),
];

describe("the order of a turn", () => {
  test("stored parts follow the order of the messages", () => {
    const view = viewOfTranscript(turn(MESSAGES));
    expect(view.parts.map((part) => part.kind)).toEqual(["reasoning", "text", "tool", "user", "reasoning", "text", "report"]);
    expect(view.userMessages[0]!.text).toBe("brief");
  });

  test("live parts are the same as the stored ones", () => {
    const events = MESSAGES.map((message, at) => ({ e: { kind: FeedKind.messageAppended, seq: at + 1, message } }));
    const live = viewOfLive(events.reduce(reduceFeed, emptyLiveTurn("brief", "t1")), "t1");
    expect(live.parts.map((part) => part.kind)).toEqual(["reasoning", "text", "user", "reasoning", "text", "report"]);
  });

  test("is drawn in that order", () => {
    const demo = createDemoBackend({ validate: true });
    const ui = render(
      <ClientProvider value={{ client: demo.client, mode: "demo", label: "demo" }}>
        <QueryClientProvider client={createQueryClient()}>
          <TurnMessages view={viewOfTranscript(turn(MESSAGES))} sessionId="s0" />
        </QueryClientProvider>
      </ClientProvider>,
    );
    const content = ui.container.textContent ?? "";
    const words = ["brief", "Starting.", "bun test", "How is the progress?", "Tests are running."];
    const at = words.map((word) => content.indexOf(word));
    expect(at.every((index) => index >= 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    // the thoughts are kept, each where the model had them, folded
    expect(ui.container.textContent?.match(/Thought/g)).toHaveLength(2);
  });

  test("a steer said before any part comes right after the first message", () => {
    const view = viewOfTranscript(turn([text("user", "brief"), text("user", "How is the progress?"), toolUse, toolResult]));
    expect(view.parts.map((part) => part.kind)).toEqual(["user", "tool"]);
  });
});
