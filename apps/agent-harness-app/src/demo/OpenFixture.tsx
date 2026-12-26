import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";

import { MessageScrollerContent, MessageScrollerItem } from "@/components/ui/message-scroller";
import { ClientProvider } from "../client/ClientProvider";
import { QueryClientProvider, createQueryClient } from "../client/Query";
import { preloadCodeEditor, useCodeEditorReady } from "../features/markdown/CodeFence";
import { TurnCard } from "../features/chat/TurnCard";
import { MEASURED_TURNS } from "../features/chat/Transcript";
import { TranscriptScroller } from "../features/chat/TranscriptScroller";
import { TurnStage } from "../feed/TurnStage";
import type { TurnView } from "../feed/TurnView";
import { createDemoBackend } from "./Backend";
import "../index.css";

// A chat that opens like the real one: a loading placeholder, then a page of turns (prose, lists and code blocks) in one commit.
// Query: n (turns, 30), delay (ms the "read" takes, 60), gate=0 (the open gate off), measured=0 (every turn may be skipped by the browser).
const params = new URLSearchParams(window.location.search);
const count = Number(params.get("n") ?? "30");
const delay = Number(params.get("delay") ?? "60");
const gate = params.get("gate") !== "0";
const measured = params.get("measured") !== "0";
// warm=1: the code editor is loaded before the chat opens (an app that has been open a while); warm=0: the very first chat after a cold start.
const warm = params.get("warm") !== "0";
// A heavy newest turn: `blocks` code blocks in its answer, `md` KiB of prose in it, `tools` tool calls before it.
const blocks = Number(params.get("blocks") ?? "0");
const prose = Number(params.get("md") ?? "0");
const toolCount = Number(params.get("tools") ?? "0");

const demo = createDemoBackend({ validate: true });
const queries = createQueryClient();
const actions = { onCancel: () => undefined, onRegenerate: () => undefined, onEdit: () => undefined, onBranch: () => undefined, onShowTimeline: () => undefined };
const NOW = Date.now();

const code = (lines: number, at: number): string => "```ts\n" + Array.from({ length: lines }, (_, line) => `const value${at}_${line} = compute(${line}, "${"x".repeat(10 + ((at + line) % 30))}");`).join("\n") + "\n```";

const turn = (at: number): TurnView => ({
  turnId: `t${at}`,
  state: TurnStage.FinalAnswer,
  live: false,
  userText: `Question ${at + 1}: how does the part number ${at} work?`,
  userMessages: [{ messageId: `u${at}`, text: `Question ${at + 1}: how does the part number ${at} work?`, attachments: [] }],
  attachments: [],
  trigger: null,
  jobId: null,
  assignmentResults: [],
  parts: [{ kind: "text", text: `Here is how part ${at} works.\n\n${"It reads the value, checks it and writes the result. ".repeat(1 + (at % 4))}\n\n${code(3 + (at % 9), at)}\n\n- first point\n- second point\n\n${at % 3 === 0 ? code(6, at + 100) : "That is all."}` }],
  tools: {},
  streaming: "",
  reasoning: "",
  error: null,
  retrying: null,
  usage: null,
  model: null,
  answerMessageId: `m${at}`,
  userMessageId: `u${at}`,
  separators: [],
  startedAt: NOW - 600_000 + at * 1000,
  endedAt: NOW - 600_000 + at * 1000 + 20_000,
});

const SENTENCE = "It reads the **value**, checks `the input` and writes the [result](https://example.com). ";
const heavyAnswer = (): string => {
  const sections = Math.max(1, blocks, Math.ceil(prose / 2));
  const repeat = prose > 0 ? Math.ceil((prose * 1024) / (SENTENCE.length * sections)) : 2;
  return Array.from({ length: sections }, (_, at) => `## Section ${at + 1}\n\n${SENTENCE.repeat(repeat)}${at < blocks ? `\n\n${code(8 + (at % 9), at)}` : ""}`).join("\n\n");
};

function heavy(view: TurnView): TurnView {
  if (blocks === 0 && prose === 0 && toolCount === 0) return view;
  const calls = Array.from({ length: toolCount }, (_, at) => `call${at}`);
  const tools = Object.fromEntries(calls.map((callId) => [callId, { callId, toolUseId: callId, name: "bash", input: { command: `echo ${callId}` }, status: "succeeded" as const, output: "line of output\n".repeat(20), isError: false }]));
  const answer = blocks === 0 && prose === 0 ? view.parts : [{ kind: "text" as const, text: `${heavyAnswer()}\n\nThe end of the answer.` }];
  return { ...view, tools, parts: [...calls.map((callId) => ({ kind: "tool" as const, callId })), ...answer] };
}

const TURNS = Array.from({ length: count }, (_, at) => (at === count - 1 ? heavy(turn(at)) : turn(at)));

function Fixture() {
  const [loaded, setLoaded] = useState(false);
  const editorReady = useCodeEditorReady(gate ? 400 : 0);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    void (warm ? preloadCodeEditor() : Promise.resolve()).then(() => { timer = setTimeout(() => { performance.mark("open-loaded"); setLoaded(true); }, delay); });
    return () => clearTimeout(timer);
  }, []);
  return (
    <ClientProvider value={{ mode: "demo", client: demo.client, label: "fixture" }}>
      <QueryClientProvider client={queries}>
        <div className="mx-auto flex h-full max-w-3xl flex-col bg-background text-foreground">
          <TranscriptScroller {...(gate ? { ready: loaded && editorReady, arrived: loaded } : {})} viewportClassName="pt-6 px-4">
            <MessageScrollerContent>
              {loaded ? null : <p role="status" className="text-sm text-muted-foreground">Loading…</p>}
              {loaded ? TURNS.map((view, index) => (
                <MessageScrollerItem key={view.turnId} messageId={view.turnId} measured={measured && index >= TURNS.length - MEASURED_TURNS}>
                  <TurnCard view={view} sessionId="fixture" isLast={index === TURNS.length - 1} busy={false} actions={actions} />
                </MessageScrollerItem>
              )) : null}
            </MessageScrollerContent>
          </TranscriptScroller>
        </div>
      </QueryClientProvider>
    </ClientProvider>
  );
}

const root = document.getElementById("root");
if (root !== null) {
  createRoot(root).render(<Fixture />);
}
