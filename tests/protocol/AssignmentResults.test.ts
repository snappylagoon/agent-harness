import { expect, test } from "bun:test";

import { AiJobState, jobResultText } from "@agent-harness/agent/tools/Jobs";
import { ASSIGNMENT_RESULT_STATUSES, AssignmentResult, AssignmentResultStatus, DELEGATE_RESULT_STATUSES, DelegateResult, DelegateResultStatus, parseAssignmentResults, parseDelegateResults } from "@agent-harness/protocol";

const block = (tag: string, status = "done", id = "job_1") => `<${tag} job="${id}" status="${status}" session="ses_1" call="call_1" issue="7">\nagent_start ${status}\nall green\nsecond line\n</${tag}>`;

test.each(ASSIGNMENT_RESULT_STATUSES)("current and stored result blocks preserve %s", (status) => {
  const current = parseAssignmentResults(block("assignment_result", status));
  expect(current).toEqual(parseDelegateResults(block("delegate_result", status)));
  expect(current.rest).toBe("");
  expect(AssignmentResult.parse(current.results[0])).toMatchObject({ job_id: "job_1", status, session_id: "ses_1", call_id: "call_1", tool: "agent_start", issue: 7, summary: "all green", text: "all green\nsecond line" });
});

test("mixed replay blocks retain order and surrounding text on repeated reads", () => {
  const text = `before\n${block("delegate_result", "done", "old")}\n${block("assignment_result", "failed", "new")}\nafter`;
  const first = parseAssignmentResults(text);
  expect(first.results.map((result) => result.job_id)).toEqual(["old", "new"]);
  expect(first.rest).toBe("before\n\nafter");
  expect(parseAssignmentResults(text)).toEqual(first);
});

test.each([
  block("assignment_result", "invalid"),
  block("assignment_result").replace('job="job_1"', 'job=""'),
  block("assignment_result").replace("</assignment_result>", "</delegate_result>"),
])("invalid result stays in the transcript: %s", (text) => {
  expect(parseAssignmentResults(text)).toEqual({ results: [], rest: text });
});

test("legacy exports share the canonical schemas, values and parser", () => {
  expect(DelegateResult).toBe(AssignmentResult);
  expect(DelegateResultStatus).toBe(AssignmentResultStatus);
  expect(DELEGATE_RESULT_STATUSES).toBe(ASSIGNMENT_RESULT_STATUSES);
  expect(parseDelegateResults).toBe(parseAssignmentResults);
});

const withOuterResultTag = (text: string, tag: "delegate_result" | "assignment_result"): string =>
  text.replace(/^<(?:delegate_result|assignment_result) /m, `<${tag} `).replace(/^<\/(?:delegate_result|assignment_result)>$/m, `</${tag}>`);

test("current and canonical result blocks from the writer parse to the same result", () => {
  const record = { id: "j_0123456789ab", tool: "builder", callId: "call-7", state: AiJobState.Succeeded, output: "built it\nsecond line", error: null, childSessionId: "s_child", issue: 12 };
  const legacy = jobResultText(record);
  const canonical = withOuterResultTag(legacy, "assignment_result");
  const parsed = parseAssignmentResults(legacy);
  expect(parseAssignmentResults(canonical)).toEqual(parsed);
  expect(parsed.results).toEqual([{
    job_id: "j_0123456789ab", call_id: "call-7", tool: "builder", status: "done", session_id: "s_child", issue: 12, summary: "built it", text: "built it\nsecond line",
  }]);
});

test.each([
  ["delegate_result", "see </delegate_result> and <b>x</b>"],
  ["assignment_result", "see </delegate_result> and <b>x</b>"],
  ["assignment_result", "see </assignment_result> and <b>x</b>"],
] as const)("%s outer tag keeps escaped payload %s unchanged and readable", (tag, content) => {
  const written = jobResultText({ id: "job-1", tool: "builder", state: AiJobState.Succeeded, output: content, error: null, childSessionId: null });
  const text = withOuterResultTag(written, tag);
  const payloadTag = content.slice(content.indexOf("</"), content.indexOf(">") + 1);
  expect(text).toContain(`&lt;${payloadTag.slice(1)}`);
  expect(text).toContain("&lt;b>x&lt;/b>");
  expect(parseAssignmentResults(text).results[0]?.text).toBe(content);
});
