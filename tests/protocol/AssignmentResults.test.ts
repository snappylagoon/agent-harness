import { expect, test } from "bun:test";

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
