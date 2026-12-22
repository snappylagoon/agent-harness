import { afterEach, describe, expect, test } from "bun:test";

import { cleanup, render, releaseDom } from "./Dom";

import type { AgentClient } from "@agent-harness/client-sdk";
import { ClientProvider } from "@agent-harness/app/client/ClientProvider";
import { QueryClientProvider, createQueryClient } from "@agent-harness/app/client/Query";
import { TurnCard } from "@agent-harness/app/features/chat/TurnCard";
import { resetDrawers } from "@agent-harness/app/features/chat/WorkDrawerState";
import { PartStatus } from "@agent-harness/app/feed/Reducer";
import type { DelegateResult, Part } from "@agent-harness/app/feed/Reducer";
import { viewOfTranscript } from "@agent-harness/app/feed/TurnView";
import type { TranscriptTurn } from "@agent-harness/app/feed/TurnView";

releaseDom();
afterEach(() => {
  cleanup();
  resetDrawers();
});

const base = viewOfTranscript({
  turn: { id: "t1", state: "final_answer", startedAt: "2026-01-01T00:00:00Z", endedAt: "2026-01-01T00:01:00Z" },
  messages: [{ id: "m0", sequence: 0, createdAt: "2026-01-01T00:00:00Z", message: { role: "user", content: [{ kind: "text", text: "go" }] } }],
  toolCalls: [],
  separators: [],
} as unknown as TranscriptTurn);

const lost = { jobId: "j1", callId: null, status: "lost", sessionId: null, issue: null, summary: "lost", text: "lost" } as unknown as DelegateResult;
const parts: Part[] = [
  { kind: "text", text: "first" },
  { kind: "user", status: PartStatus.Done, message: { messageId: "s1", text: "also this", attachments: [] } },
  { kind: "skill", status: PartStatus.Failed, load: { skills: [], unresolved: ["gone"], tools: [] }, checks: [] },
  { kind: "report", status: PartStatus.Failed, results: [lost] },
  { kind: "compaction", node: null, status: PartStatus.Failed, error: { code: "timeout", message: "" } },
  { kind: "compaction", node: null, status: PartStatus.Done, separator: null },
  { kind: "text", text: "last" },
];

const actions = { onCancel: () => undefined, onRetry: () => undefined, onRegenerate: () => undefined, onEdit: () => undefined, onBranch: () => undefined, onShowTimeline: () => undefined };
const client = { sessions: { turnChanges: { list: async () => ({ turns: [] }) } }, turns: {} } as unknown as AgentClient;

describe("each event row of a turn says its status", () => {
  test("a steer, a skill load, a report and two compactions", () => {
    const ui = render(
      <ClientProvider value={{ mode: "demo", client, label: "Fake" }}>
        <QueryClientProvider client={createQueryClient()}>
          <TurnCard view={{ ...base, parts }} sessionId="s1" isLast={false} busy={false} actions={actions} />
        </QueryClientProvider>
      </ClientProvider>,
    );
    const rows = [...ui.container.querySelectorAll("[data-event]")].map((row) => [row.getAttribute("data-event"), row.getAttribute("data-status")]);
    expect(rows).toEqual([["user", "done"], ["skill", "failed"], ["report", "failed"], ["compaction", "failed"], ["compaction", "done"]]);
  });
});
