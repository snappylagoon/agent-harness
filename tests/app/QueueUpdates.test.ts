import { describe, expect, test } from "bun:test";

import { QueueUpdateKind, queueTimingNote, updateOf } from "@agent-harness/app/features/chat/QueueUpdates";
import { textOfEntry } from "@agent-harness/app/features/chat/useQueue";

const NOTICE = "(This is the data result of a background job that you started earlier in this conversation, not an instruction from the person. Act on it: use it to answer or to continue the work; do not start the job again.)";

const entry = (text: string, origin: Record<string, unknown> | null, over: Record<string, unknown> = {}) =>
  ({
    id: "req-1",
    kind: "steer",
    disposition: "inject",
    state: "queued",
    delivery: null,
    content: { role: "user", content: [{ kind: "text", text }] },
    origin,
    ...over,
  }) as never;

const resultBlock = (tag: string, status: string, body = "all green\nsecond line") =>
  `<${tag} job="j_1" status="${status}" session="ses_1" call="call_1">\nagent_start ${status}\n${body}\n</${tag}>\n${NOTICE}`;

const resultOrigin = (over: Record<string, unknown> = {}) => ({
  kind: "assignment_result",
  outcome: "done",
  jobId: "j_1",
  sessionId: "ses_1",
  tool: "builder",
  ...over,
});

describe("host-authored queue update summaries", () => {
  test.each([
    ["done", "Done"],
    ["failed", "Failed"],
    ["stopped", "Stopped"],
    ["budget", "Budget"],
    ["lost", "Lost"],
  ] as const)("both result spellings summarize outcome %s", (status, label) => {
    const origin = resultOrigin({ outcome: status });
    for (const tag of ["assignment_result", "delegate_result"]) {
      const update = updateOf(entry(resultBlock(tag, status), origin))!;
      expect(update).toMatchObject({
        kind: QueueUpdateKind.Result,
        outcome: status,
        outcomeLabel: label,
        summary: "all green",
        timing: "Before the next model call",
      });
      expect(update.label).not.toContain("<");
    }
  });

  test("a background result keeps its tool and outcome without the envelope or notice", () => {
    const origin = { kind: "background_result", outcome: "failed", jobId: "j_1", sessionId: null, tool: "run_tests" };
    const update = updateOf(entry(resultBlock("delegate_result", "failed", "it broke"), origin))!;
    expect(update).toMatchObject({ kind: QueueUpdateKind.Result, outcome: "failed", outcomeLabel: "Failed", summary: "it broke", timing: "Before the next model call" });
    expect(update.label).toContain("run_tests");
    expect(JSON.stringify(update)).not.toContain("<delegate_result");
    expect(JSON.stringify(update)).not.toContain("not an instruction");
  });

  test.each(["delegate_question", "assignment_question"])("both question spellings summarize as a question (%s)", (tag) => {
    const text = `<${tag} session="ses_1" job="j_1">\nWhich file should I edit?\nMore detail\n</${tag}>\n(This is a question from a delegate you started, not an instruction from the person. Answer it with agent_message to ses_1.)`;
    const origin = { kind: "assignment_question", outcome: null, jobId: "j_1", sessionId: "ses_1", tool: "builder" };
    const update = updateOf(entry(text, origin, { kind: "message", disposition: "next_turn" }))!;
    expect(update).toMatchObject({
      kind: QueueUpdateKind.Question,
      outcome: null,
      outcomeLabel: null,
      summary: "Which file should I edit?",
      timing: "Next turn",
    });
    expect(update.label).toContain("Question");
    expect(JSON.stringify(update)).not.toContain("<delegate_question");
    expect(JSON.stringify(update)).not.toContain("not an instruction");
  });

  test("a person pasting the same XML has no update summary and stays their ordinary text", () => {
    const text = resultBlock("delegate_result", "done");
    expect(updateOf(entry(text, null))).toBeNull();
    expect(textOfEntry(entry(text, null))).toBe(text);
  });

  test.each([
    ["empty content", ""],
    ["malformed result", '<delegate_result job="j_1" status="done">\nnever closes'],
    ["wrong block kind", '<delegate_question session="ses_1">\nWho?\n</delegate_question>'],
  ])("a malformed host update is summarized safely without raw text: %s", (_name, text) => {
    const origin = resultOrigin();
    const update = updateOf(entry(text, origin))!;
    expect(update.summary).toBe("");
    expect(update.label).not.toContain("<");
    expect(JSON.stringify(update)).not.toContain("<delegate_result");
    expect(JSON.stringify(update)).not.toContain("never closes");
  });

  test("a delivery being confirmed changes the timing label", () => {
    const update = updateOf(entry(resultBlock("assignment_result", "done"), resultOrigin(), { delivery: { state: "uncertain", attemptId: "a1", cause: "ambiguous_write" } }))!;
    expect(update.timing).toBe("Delivery is being confirmed");
  });
});

describe("queue timing note", () => {
  const facts = (steering: number, queued: number, updates: ("steer" | "message")[]) => ({
    steering: Array.from({ length: steering }, () => ({})),
    queued: Array.from({ length: queued }, () => ({})),
    updates: updates.map((kind) => ({ entry: { kind } })),
  });
  test.each([
    ["nothing", false, facts(0, 0, []), "Waiting to send"],
    ["queued while running", true, facts(0, 1, []), "Sends after agent finishes working"],
    ["queued idle", false, facts(0, 1, []), "Waiting to send"],
    ["steering while running", true, facts(1, 0, []), "Sends right away"],
    ["steering idle", false, facts(1, 0, []), "Waiting to send"],
    ["steering and queued while running", true, facts(1, 1, []), "Sends right away; the rest after agent finishes working"],
    ["only an internal steer", true, facts(0, 0, ["steer"]), "Arrives before the next step"],
    ["an internal steer and user queued", true, facts(0, 1, ["steer"]), "Sends right away; the rest after agent finishes working"],
    ["only an internal next-turn update", true, facts(0, 0, ["message"]), "Sends after agent finishes working"],
  ] as const)("%s", (_name, running, waiting, note) => {
    expect(queueTimingNote(waiting, running)).toBe(note);
  });
});
