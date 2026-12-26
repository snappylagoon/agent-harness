import { describe, expect, test } from "bun:test";

import { DelegateResultStatus, jobHandleText, jobMovedToBackgroundText, jobResultText } from "@agent-harness/agent/tools/Jobs";
import { TurnTrigger } from "@agent-harness/core/TurnTrigger";
import { DELEGATE_RESULT_STATUSES, DelegateResult, TURN_TRIGGERS, isBackgroundJobHandle, parseAssignmentResults, parseJobHandle } from "@agent-harness/protocol";

const job = (state: string, over: Record<string, unknown> = {}) =>
  ({ id: "job-1", tool: "delegate", state, output: "all green\nsecond line", error: null, childSessionId: null, ...over }) as never;

describe("parseAssignmentResults reads what jobResultText writes", () => {
  const cases: { name: string; job: never; status: DelegateResultStatus; summary: string }[] = [
    { name: "done", job: job("succeeded"), status: "done", summary: "all green" },
    { name: "failed", job: job("failed", { error: "it broke" }), status: "failed", summary: "it broke" },
    { name: "budget", job: job("failed", { error: "ran out of its steps" }), status: "budget", summary: "ran out of its steps" },
    { name: "lost", job: job("lost"), status: "lost", summary: "the process that ran it stopped; whatever it had done stays done" },
    { name: "stopped", job: job("canceled", { error: "stopped by the person" }), status: "stopped", summary: "stopped by the person" },
  ];
  test.each(cases)("$name", ({ job: one, status, summary }) => {
    const { results, rest } = parseAssignmentResults(jobResultText(one));
    expect(results).toEqual([{ job_id: "job-1", call_id: null, tool: "delegate", status, session_id: null, issue: null, summary, text: expect.any(String) }]);
    expect(DelegateResult.safeParse(results[0]).success).toBe(true);
    expect(rest).toBe("");
  });

  test("the optional attributes: call, session and issue", () => {
    const text = jobResultText(job("succeeded", { callId: "call-9", childSessionId: "ses-2", issue: 14 }));
    expect(parseAssignmentResults(text).results[0]).toMatchObject({ call_id: "call-9", session_id: "ses-2", issue: 14 });
  });

  test("two blocks in one message, and the words around them are kept", () => {
    const text = `hello\n\n${jobResultText(job("succeeded", { id: "a" }))}\n\n${jobResultText(job("failed", { id: "b", error: "no" }))}\n\nbye`;
    const { results, rest } = parseAssignmentResults(text);
    expect(results.map((one) => [one.job_id, one.status])).toEqual([["a", "done"], ["b", "failed"]]);
    expect(rest).toBe("hello\n\nbye");
  });

  test("a closing tag in the delegate's text is escaped by the builder and comes back unescaped", () => {
    const { results } = parseAssignmentResults(jobResultText(job("succeeded", { output: "see </delegate_result> and <b>x</b>" })));
    expect(results).toHaveLength(1);
    expect(results[0]?.text).toBe("see </delegate_result> and <b>x</b>");
  });

  test("the summary is the first non-empty line, cut to 200 characters", () => {
    const { results } = parseAssignmentResults(jobResultText(job("succeeded", { output: `\n\n${"x".repeat(300)}` })));
    expect(results[0]?.summary).toHaveLength(200);
  });

  test("a text without a block gives no results and is returned whole", () => {
    expect(parseAssignmentResults("just a question")).toEqual({ results: [], rest: "just a question" });
  });
});

describe("the wire lists equal the shared constants", () => {
  test("statuses equal DelegateResultStatus of the agent package", () => {
    expect([...DELEGATE_RESULT_STATUSES].sort()).toEqual(Object.values(DelegateResultStatus).sort());
  });
  test("triggers equal TurnTrigger of the core package", () => {
    expect([...TURN_TRIGGERS].sort()).toEqual(Object.values(TurnTrigger).sort());
  });
});

describe("parseJobHandle reads what jobHandleText writes", () => {
  const cases = [
    { name: "a delegate with its session", job: { id: "j_1", tool: "researcher", childSessionId: "s_2" }, read: { job_id: "j_1", tool: "researcher", session_id: "s_2" } },
    { name: "a job with no session", job: { id: "j_1", tool: "bash", childSessionId: null }, read: null },
  ];
  test.each(cases)("$name", ({ job: one, read }) => {
    const handle = jobHandleText(one);
    expect(parseJobHandle(handle)).toEqual(read);
    expect(isBackgroundJobHandle(handle)).toBe(true);
  });

  test("a foreground tool moved to the background on steer is recognized as a background job handle", () => {
    const handle = jobMovedToBackgroundText({ id: "j_1", tool: "bash" });
    expect(isBackgroundJobHandle(handle)).toBe(true);
    expect(parseJobHandle(handle)).toBeNull();
  });

  test("any other output", () => {
    expect(parseJobHandle("found 2 notes")).toBeNull();
    expect(isBackgroundJobHandle("found 2 notes")).toBe(false);
    expect(parseJobHandle(null)).toBeNull();
  });
});
