import { useState } from "react";
import { createRoot } from "react-dom/client";

import { MessageScrollerContent, MessageScrollerItem } from "@/components/ui/message-scroller";
import { ClientProvider } from "../client/ClientProvider";
import { QueryClientProvider, createQueryClient } from "../client/Query";
import { MessageRail } from "../features/chat/MessageRailView";
import { railMarksOf } from "../features/chat/MessageRail";
import { TurnCard } from "../features/chat/TurnCard";
import { TranscriptScroller } from "../features/chat/TranscriptScroller";
import type { ToolView } from "../feed/Reducer";
import { TurnStage } from "../feed/TurnStage";
import type { TurnView } from "../feed/TurnView";
import { createDemoBackend } from "./Backend";
import "../index.css";

// `?rail=N` shows N turns (every 4th with a Worked for drawer, every 9th started by a sub-agent) in a full-width chat column with the message rail and a fake 96px dock.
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

const longText = (count: number, what: string): string => Array.from({ length: count }, (_, at) => `${what} line ${at + 1}: a sentence long enough to be a real line of text in a chat bubble, and a little more.`).join("\n");

const SCENARIOS: Readonly<Record<string, () => TurnView>> = {
  // "Show full message": a 40-line message, a long tool request and result, a long shell output, a 500-line result, a result of 20 lines (past the cut, under the max height), a long sub-agent report, and a short message that must stay whole
  long: () => {
    const user = longText(40, "User");
    const rows: ToolView[] = [
      tool("req", { name: "lookup", input: { query: longText(30, "Request") }, output: longText(60, "Result") }),
      command("sh", "ls"),
      tool("big", { name: "dump", input: { query: longText(20, "Big request") }, output: longText(500, "Big result") }),
      tool("mid", { name: "peek", input: { query: longText(18, "Mid request") }, output: longText(20, "Mid result") }),
    ];
    rows[1] = tool("sh", { input: { command: "ls -la" }, output: `[exit 0 in 0.1 s]\n${longText(50, "Shell")}` });
    return base("long", {
      userText: user,
      userMessages: [{ messageId: "u1", text: user, attachments: [] }],
      answerMessageId: "m1",
      state: TurnStage.Running,
      live: true,
      startedAt: NOW - 30_000,
      endedAt: null,
      parts: [...rows.map((row) => ({ kind: "tool" as const, callId: row.callId })), { kind: "report" as const, results: [{ job_id: "j9", session_id: "s9", status: "done", text: longText(40, "Report") } as never] }],
      tools: Object.fromEntries(rows.map((row) => [row.callId, row])),
    });
  },
  short: () => base("short", { userText: "A short question.", userMessages: [{ messageId: "u2", text: "A short question.", attachments: [] }], answerMessageId: "m1", parts: [{ kind: "text", text: "A short answer." }] }),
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
  agentTools: () => {
    const live = params.has("live");
    const rows = [
      command("before", "git status"),
      tool("builder", { name: "agent_builder", input: { task: "Prepare the transcript update" }, output: HANDLE }),
      tool("explorer", { name: "agent_explorer", input: { task: "Find the transcript grouping rules" }, status: live ? "running" : "succeeded", output: live ? null : "Found the transcript grouping rules." }),
      tool("reviewer", { name: "agent_reviewer", input: { task: "Review the transcript change" }, status: live ? "pending" : "failed", isError: !live, output: live ? null : "The reviewer was unavailable." }),
      tool("message", { name: "agent_message", input: { to: "s2", text: "Please check the error row." }, output: "Sent to s2." }),
      tool("session", { name: "agent_session", input: { target: "s2", detail: "status", wait: 15 }, output: "Session state: done." }),
      tool("parent", { name: "agent_ask_parent", input: { text: "Is there another case to check?" }, output: "Sent. The answer arrives as a message from your parent." }),
      command("after", "git diff --stat"),
    ];
    return base("agentTools", {
      live,
      state: live ? TurnStage.Running : TurnStage.FinalAnswer,
      startedAt: NOW - 76_000,
      endedAt: live ? null : NOW,
      parts: [...rows.map((row) => ({ kind: "tool" as const, callId: row.callId })), { kind: "text", text: "I checked the transcript rows." }],
      tools: Object.fromEntries(rows.map((row) => [row.callId, row])),
    });
  },
  agentQuestion: () => {
    const text = '<delegate_question session="s2" job="j1">\nWhich transcript should I review?\n</delegate_question>';
    return base("agentQuestion", {
      userText: text,
      userMessages: [{ messageId: null, text, attachments: [] }],
      parts: [{ kind: "text", text: "Review the finished transcript." }],
    });
  },
  agentReport: () =>
    base("agentReport", {
      userText: "",
      userMessages: [],
      trigger: "job_result",
      delegateResults: [{ job_id: "j1", call_id: "builder", status: "done", session_id: "s2", issue: null, summary: "Review finished.", text: "Review finished. The session link opens the child chat." }],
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

const railTurns = (count: number): TurnView[] =>
  Array.from({ length: count }, (_, at) => {
    const id = `r${at}`;
    const text = `Question ${at + 1}: how does part ${at + 1} of the rail work?`;
    const answer = `Answer ${at + 1}. The [rail](https://example.com) keeps one mark per turn and a card with the final message.\n\n${"More lines of the answer so that this turn has some height. ".repeat(at % 3 === 0 ? 14 : 3)}`;
    const view = at % 4 === 0 ? finished(id) : base(id, { answerMessageId: "m", parts: [{ kind: "text", text: answer }] });
    const withText = at % 4 === 0 ? { ...view, parts: [...view.parts.slice(0, -1), { kind: "text" as const, text: answer }] } : view;
    return at % 9 === 8 ? { ...withText, userText: "", userMessages: [], trigger: "job_result" } : { ...withText, userText: text, userMessages: [{ messageId: null, text, attachments: [] }] };
  });

function RailFixture({ count }: { count: number }) {
  const turns = railTurns(count);
  return (
    <ClientProvider value={{ mode: "demo", client: demo.client, label: "fixture" }}>
      <QueryClientProvider client={queries}>
        <section className="@container/chat relative flex h-full w-full flex-col bg-background text-foreground">
          <div className="relative flex min-h-0 flex-1 flex-col">
            <TranscriptScroller
              className="min-w-0 flex-1"
              viewportClassName="pt-6 px-4 @xl/chat:px-6 @3xl/chat:px-8"
              viewportStyle={{ paddingBottom: 96 }}
              buttonStyle={{ bottom: 96 + 16 }}
              overlay={<MessageRail marks={railMarksOf(turns)} inset={96} onReveal={() => undefined} />}
            >
              <MessageScrollerContent className="mx-auto flex w-full max-w-3xl flex-col gap-6">
                {turns.map((view) => (
                  <MessageScrollerItem key={view.turnId} messageId={view.turnId}>
                    <TurnCard view={view} sessionId="fixture" isLast={false} busy={false} actions={actions} />
                  </MessageScrollerItem>
                ))}
              </MessageScrollerContent>
            </TranscriptScroller>
            <div className="absolute inset-x-0 bottom-0 z-10 flex h-24 items-center justify-center border-t bg-background text-sm text-muted-foreground">composer dock (fake)</div>
          </div>
        </section>
      </QueryClientProvider>
    </ClientProvider>
  );
}

function Fixture() {
  const [ended, setEnded] = useState(false);
  const [firstLaunchLinked, setFirstLaunchLinked] = useState(false);
  const only = params.get("only");
  const launchGroup = only === "agentTools" && params.has("launchGroup");
  const pad = Number(params.get("pad") ?? "0");
  const ids = only === null ? Object.keys(SCENARIOS) : [only];
  const turns = [
    ...Array.from({ length: pad }, (_, at) => ({ ...finished(`old${at}`), turnId: `old${at}` })),
    ...ids.map((id) => {
      const view = SCENARIOS[id]!();
      if (launchGroup) {
        const { builder, explorer, reviewer } = view.tools;
        return {
          ...view,
          tools: {
            ...view.tools,
            builder: firstLaunchLinked ? builder! : { ...builder!, status: "running" as const, output: null },
            explorer: { ...explorer!, status: "succeeded" as const, output: "Started job j2 for agent_explorer. Its session is s3. It runs in the background." },
            reviewer: { ...reviewer!, status: "succeeded" as const, output: "Started job j3 for agent_reviewer. Its session is s4. It runs in the background." },
          },
        };
      }
      return id === "working" && ended ? { ...view, state: TurnStage.FinalAnswer, live: false, endedAt: Date.now(), answerMessageId: "m1", parts: [...view.parts, { kind: "text" as const, text: "Done: the worktree is made." }] } : view;
    }),
  ];
  if (params.get("rail") !== null) return <RailFixture count={Number(params.get("rail"))} />;
  return (
    <ClientProvider value={{ mode: "demo", client: demo.client, label: "fixture" }}>
      <QueryClientProvider client={queries}>
        <div className="mx-auto flex h-full max-w-2xl flex-col bg-background text-foreground">
          {launchGroup ? (
            <button type="button" className="border p-1 text-xs" onClick={() => setFirstLaunchLinked(true)}>Deliver Builder handle</button>
          ) : (
            <button type="button" data-testid="end" className="border p-1 text-xs" onClick={() => setEnded(true)}>End the turn</button>
          )}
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
