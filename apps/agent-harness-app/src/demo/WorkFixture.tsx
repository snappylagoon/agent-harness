import { useState } from "react";
import { createRoot } from "react-dom/client";

import { MessageScrollerContent, MessageScrollerItem } from "@/components/ui/message-scroller";
import { ClientProvider } from "../client/ClientProvider";
import { QueryClientProvider, createQueryClient } from "../client/Query";
import { TurnCard } from "../features/chat/TurnCard";
import { TranscriptScroller } from "../features/chat/TranscriptScroller";
import type { ToolView } from "../feed/Reducer";
import { TurnStage } from "../feed/TurnStage";
import type { TurnView } from "../feed/TurnView";
import { createDemoBackend } from "./Backend";
import "../index.css";

// DEMO ONLY (see work-fixture.html): real TurnCards in the real chat scroller, fed with fixed turns. `?theme=dark` switches the theme; `?only=<id>` shows one turn;
// the "End the turn" button ends the live turn (the drawer closes while the chat is pinned to the end); `?pad=N` adds N old turns above, to scroll.
const params = new URLSearchParams(window.location.search);
if (params.get("theme") === "dark") {
  document.documentElement.classList.add("dark");
}

const demo = createDemoBackend({ validate: true });
const queries = createQueryClient();
const actions = { onCancel: () => undefined, onRetry: () => undefined, onRegenerate: () => undefined, onEdit: () => undefined, onBranch: () => undefined, onShowTimeline: () => undefined };

const tool = (callId: string, change: Partial<ToolView> = {}): ToolView => ({ callId, toolUseId: callId, name: "bash", input: {}, status: "succeeded", output: "[exit 0 in 0.1 s]\nok", isError: false, askId: null, access: null, decidedBy: null, reason: null, ...change });
const command = (callId: string, text: string): ToolView => tool(callId, { input: { command: text } });
const NOW = Date.now();

const base = (turnId: string, change: Partial<TurnView>): TurnView => ({
  turnId,
  state: TurnStage.FinalAnswer,
  live: false,
  userText: "How are prompts and commands stored, and was the skill treatment applied?",
  userMessages: [{ messageId: null, text: "How are prompts and commands stored, and was the skill treatment applied?", attachments: [] }],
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
  startedAt: NOW - 600_000,
  endedAt: NOW - 600_000 + 76_000,
  ...change,
});

const HANDLE = "Started job j1 for agent_builder. Its session is s2. It runs in the background.";

const finished = (turnId: string): TurnView =>
  base(turnId, {
    answerMessageId: "m1",
    startedAt: NOW - 600_000,
    endedAt: NOW - 600_000 + 28_000,
    parts: [
      { kind: "reasoning", text: "Check how commands are stored before answering." },
      { kind: "text", text: "First I push `dev`. Then I look at how commands and prompts are stored, to answer your question." },
      { kind: "tool", callId: "a" },
      { kind: "tool", callId: "b" },
      { kind: "text", text: "The doc says (line 192) that a prompt command's expansion **replaces** the typed text before anything is stored." },
      { kind: "tool", callId: "c" },
      { kind: "text", text: "`dev` is pushed: `29af014a..5dbfe4eb`, 6 merges.\n\n**No, the same treatment was not applied to prompts and commands.** From the code and `docs/COMMANDS.md`, prompts and commands behave differently from skills." },
    ],
    tools: { a: command("a", "git push origin dev"), b: command("b", "git log --oneline -3"), c: command("c", 'sed -n 186,200p docs/COMMANDS.md | cut -c1-420; grep -rn "withText\\|expandCommand" apps') },
  });

const SCENARIOS: Readonly<Record<string, () => TurnView>> = {
  working: () =>
    base("working", {
      state: TurnStage.Running,
      live: true,
      startedAt: NOW - 12_000,
      endedAt: null,
      parts: [{ kind: "tool", callId: "a" }],
      tools: { a: tool("a", { status: "running", output: null, input: { command: "git branch --show-current && git rev-parse --short dev && git worktree add -b feature/work-drawer ../worktrees/work-drawer dev" } }) },
    }),
  waiting: () =>
    base("waiting", {
      state: TurnStage.AwaitingApproval,
      live: true,
      startedAt: NOW - 40_000,
      endedAt: null,
      parts: [{ kind: "tool", callId: "a" }, { kind: "tool", callId: "b" }],
      tools: { a: command("a", "git status"), b: tool("b", { name: "write_note", status: "awaiting_approval", output: null, askId: "approve:b" }) },
    }),
  worked: () => finished("worked"),
  agent: () =>
    base("agent", {
      answerMessageId: "m1",
      parts: [
        { kind: "reasoning", text: "I will delegate the change." },
        { kind: "tool", callId: "a" },
        { kind: "tool", callId: "d" },
        { kind: "text", text: "The sub-agent is on it." },
      ],
      tools: { a: command("a", "git status"), d: tool("d", { name: "agent_builder", input: { task: "Hide prompt command expansion like skills" }, output: HANDLE }) },
    }),
  // one row of each kind of tool icon, then a failed and a cancelled row (the turn is live, so the rows are listed, not folded)
  icons: () => {
    const named = (callId: string, name: string, change: Partial<ToolView> = {}): ToolView => tool(callId, { name, input: {}, output: "ok", ...change });
    const rows: ToolView[] = [
      command("shell", "git status"),
      named("read", "file_read"),
      named("edit", "file_write"),
      named("search", "grep"),
      named("web", "http_get"),
      named("agent", "agent_message"),
      named("ask", "ask_user_question"),
      named("todo", "issue_create"),
      named("other", "lookup"),
      named("failed", "file_read", { status: "failed", isError: true, output: "no such file" }),
      named("denied", "file_write", { status: "denied" }),
      tool("cancelled", { input: { command: "sleep 100" }, output: "[aborted after 3.0 s: the turn was cancelled and the command killed]" }),
      named("approval", "file_write", { status: "awaiting_approval", output: null, askId: "approve:approval" }),
    ];
    return base("icons", { state: TurnStage.Running, live: true, startedAt: NOW - 30_000, endedAt: null, parts: rows.map((row) => ({ kind: "tool" as const, callId: row.callId })), tools: Object.fromEntries(rows.map((row) => [row.callId, row])) });
  },
  iconsDone: () => {
    const view = SCENARIOS["icons"]!();
    return { ...view, turnId: "iconsDone", state: TurnStage.FinalAnswer, live: false, endedAt: NOW - 600_000 + 76_000, startedAt: NOW - 600_000, answerMessageId: "m1", parts: [...view.parts, { kind: "text" as const, text: "Done." }] };
  },
  failed: () => base("failed", { state: TurnStage.Failed, error: "The model call failed: 503 overloaded", parts: [{ kind: "tool", callId: "a" }], tools: { a: command("a", "git fetch") } }),
  failedEarly: () => base("failedEarly", { state: TurnStage.Failed, error: "The model call failed: 503 overloaded" }),
  none: () => base("none", { answerMessageId: "m1", parts: [{ kind: "text", text: "Prompts and commands are stored as files; skills are loaded by name." }] }),
};

function Fixture() {
  const [ended, setEnded] = useState(false);
  const only = params.get("only");
  const pad = Number(params.get("pad") ?? "0");
  const ids = only === null ? Object.keys(SCENARIOS) : [only];
  const turns = [
    ...Array.from({ length: pad }, (_, at) => ({ ...finished(`old${at}`), turnId: `old${at}` })),
    ...ids.map((id) => {
      const view = SCENARIOS[id]!();
      return id === "working" && ended ? { ...view, state: TurnStage.FinalAnswer, live: false, endedAt: Date.now(), answerMessageId: "m1", parts: [...view.parts, { kind: "text" as const, text: "Done: the worktree is made." }] } : view;
    }),
  ];
  return (
    <ClientProvider value={{ mode: "demo", client: demo.client, label: "fixture" }}>
      <QueryClientProvider client={queries}>
        <div className="mx-auto flex h-full max-w-2xl flex-col bg-background text-foreground">
          <button type="button" data-testid="end" className="border p-1 text-xs" onClick={() => setEnded(true)}>End the turn</button>
          <div className="min-h-0 flex-1">
            <TranscriptScroller>
              <MessageScrollerContent className="flex flex-col gap-6 px-4 py-6">
                {turns.map((view) => (
                  <MessageScrollerItem key={view.turnId} messageId={view.turnId}>
                    <TurnCard view={view} sessionId="fixture" isLast={false} busy={false} actions={actions} />
                  </MessageScrollerItem>
                ))}
              </MessageScrollerContent>
            </TranscriptScroller>
          </div>
        </div>
      </QueryClientProvider>
    </ClientProvider>
  );
}

const root = document.getElementById("root");
if (root !== null) {
  createRoot(root).render(<Fixture />);
}
