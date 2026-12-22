import { describe, expect, test } from "bun:test";

import { transcriptTurnView } from "../../apps/agent-harness-api/src/Adapters";
import { viewOfTranscript } from "../../apps/agent-harness-app/src/feed/TurnView";

type Sent = "user" | "assistant" | "tool" | "step";
let sequence = 0;
const entry = (id: string, role: Sent, content: unknown[]) => ({ id, turnId: "t", sequence: (sequence += 1), createdAt: `2026-01-01T00:00:${String(sequence).padStart(2, "0")}Z`, message: { id: null, role: { sent: role !== "step", value: role }, content } });
const text = (value: string) => ({ kind: "text", text: value });
const said = (id: string, value: string) => entry(id, "assistant", [text(value)]);
const summarised = (n: number) => [entry(`sum${n}`, "user", [text("Summary of the earlier conversation (the messages before this point are left out; this stands in for them):\n\nGoal")]), entry(`rec${n}`, "step", [{ kind: "extension", type: "summarized", summaryMessageId: `sum${n}` }])];
const squeezed = (id: string, before: number, after: number) => entry(id, "step", [{ kind: "extension", type: "context_compacted", tokensBefore: before, tokensAfter: after, activeSummaryId: null, covers: [], shrunkToolUseIds: [] }]);
const separator = (revision: number | null, over: Record<string, unknown> = {}) => ({ kind: "compacted", summaryId: null, summaryMessageId: null, revision, turnsCovered: 1, tokensBefore: 120_000, tokensAfter: 10_000 + (revision ?? 0), trigger: "tokens", placement: "during", ...over });

/** The wire read of a turn, then drawn the way the app draws it. */
function drawn(state: string, messages: ReturnType<typeof entry>[], separators: unknown[], lean = true) {
  sequence = 0;
  const wire = transcriptTurnView({ turn: { id: "t", state, startedAt: "2026-01-01T00:00:00Z", endedAt: "2026-01-01T06:00:00Z" }, messages, toolCalls: [], separators } as never, { lean }) as unknown as Parameters<typeof viewOfTranscript>[0];
  const json = { ...wire, messages: wire.messages.map((one) => ({ ...one, message: { ...one.message, role: (one.message.role as unknown as { value: string }).value } })) };
  return viewOfTranscript(json as never);
}
const kinds = (view: ReturnType<typeof viewOfTranscript>) => view.parts.map((part) => part.kind);
const revisions = (view: ReturnType<typeof viewOfTranscript>) => view.parts.flatMap((part) => (part.kind === "compaction" && part.status === "done" && part.separator?.kind === "compacted" ? [part.separator.revision] : []));
const statuses = (view: ReturnType<typeof viewOfTranscript>) => view.parts.flatMap((part) => (part.kind === "compaction" ? [part.status] : []));
const failure = (id: string, code: string) => entry(id, "step", [{ kind: "extension", type: "summary_failed", node: "summaries.session", code, message: `${code} happened` }]);

describe("a turn read from the wire keeps a work section between its compactions", () => {
  const build = (): [ReturnType<typeof entry>[], unknown[]] => {
    sequence = 0;
    const list = [entry("u", "user", [text("go")]), said("a1", "one"), ...summarised(1), said("a2", "two"), ...summarised(2), said("a3", "three")];
    return [list, [separator(2), separator(3)]];
  };

  test.each([["final_answer"], ["canceled"], ["failed"], ["timed_out"], ["exhausted"], ["running"]])("%s: summarising compactions", (state) => {
    const [messages, separators] = build();
    const view = drawn(state, messages, separators);
    expect(kinds(view)).toEqual(["text", "compaction", "text", "compaction", "text"]);
    expect(revisions(view)).toEqual([2, 3]);
  });

  test("a read that is not lean is the same", () => {
    const [messages, separators] = build();
    expect(kinds(drawn("final_answer", messages, separators, false))).toEqual(["text", "compaction", "text", "compaction", "text"]);
  });

  test("stage 1 and 2 compactions (a context_compacted record) and a summarising one in one turn", () => {
    sequence = 0;
    const messages = [entry("u", "user", [text("go")]), said("a1", "one"), squeezed("s1", 120_000, 20_000), said("a2", "two"), ...summarised(1), said("a3", "three")];
    const view = drawn("final_answer", messages, [separator(null, { tokensBefore: 120_000, tokensAfter: 20_000 }), separator(5)]);
    expect(kinds(view)).toEqual(["text", "compaction", "text", "compaction", "text"]);
    expect(revisions(view)).toEqual([null, 5]);
  });

  test("a separator that names its summary message is pointed at the first message sent after it", () => {
    sequence = 0;
    const messages = [entry("u", "user", [text("go")]), said("a1", "one"), ...summarised(1), said("a2", "two")];
    const view = drawn("final_answer", messages, [separator(2, { summaryMessageId: "sum1" })]);
    expect(kinds(view)).toEqual(["text", "compaction", "text"]);
  });

  test("a steer message between two compactions keeps its place", () => {
    sequence = 0;
    const messages = [entry("u", "user", [text("go")]), said("a1", "one"), ...summarised(1), entry("steer", "user", [text("also this")]), said("a2", "two"), ...summarised(2), said("a3", "three")];
    expect(kinds(drawn("final_answer", messages, [separator(2), separator(3)]))).toEqual(["text", "compaction", "user", "text", "compaction", "text"]);
  });

  test("a compaction with nothing sent after it still shows, before the answer", () => {
    sequence = 0;
    const messages = [entry("u", "user", [text("go")]), said("a1", "one"), ...summarised(1)];
    const view = drawn("canceled", messages, [separator(2)]);
    expect(kinds(view)).toEqual(["compaction", "text"]);
  });

  test.each([["final_answer"], ["canceled"], ["failed"], ["running"]])("%s: a failed compaction keeps its place, its status and its error", (state) => {
    sequence = 0;
    const messages = [entry("u", "user", [text("go")]), said("a1", "one"), failure("f1", "model_error"), said("a2", "two"), ...summarised(1), said("a3", "three")];
    const view = drawn(state, messages, [separator(2)]);
    expect(kinds(view)).toEqual(["text", "compaction", "text", "compaction", "text"]);
    expect(statuses(view)).toEqual(["failed", "done"]);
    expect(view.parts[1]).toMatchObject({ status: "failed", error: { code: "model_error", message: "model_error happened" } });
  });

  test("a failed compaction with nothing sent after it shows before the answer", () => {
    sequence = 0;
    const view = drawn("failed", [entry("u", "user", [text("go")]), said("a1", "one"), failure("f1", "timeout")], []);
    expect(kinds(view)).toEqual(["compaction", "text"]);
    expect(view.parts[0]).toMatchObject({ status: "failed", error: { code: "timeout" } });
  });

  test("a failed compaction is not left among the separators the turn card draws", () => {
    sequence = 0;
    const view = drawn("final_answer", [entry("u", "user", [text("go")]), said("a1", "one"), failure("f1", "timeout"), said("a2", "two")], []);
    expect(view.separators).toEqual([]);
  });
});
