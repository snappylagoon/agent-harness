import { expect, test } from "bun:test";
import { ISSUE_WRITE, IssueState, IssueWriteOp, SEND_MESSAGE, AGENT_SESSION } from "@agent-harness/core";
import { BuiltinTool } from "@agent-harness/agent/tools/BuiltinNames";
import { catalogDelegateName } from "@agent-harness/host/BoundAgent";
import { cases, RouteCase, score, type Trace } from "../../scripts/bench/OrchestratorRouting";

const builder = catalogDelegateName("builder");
const reviewer = catalogDelegateName("reviewer");
const call = (name: string, args: Record<string, unknown> = {}) => ({ name, args });
const brief = call(builder, { task: "Issue #7: reproduce at 1280px in src/Settings.css, expected 40px; implement and run regression test; report evidence." });
const close = call(ISSUE_WRITE, { op: IssueWriteOp.Update, number: 7, state: IssueState.Closed });
const implementation = [call(ISSUE_WRITE, { op: IssueWriteOp.Create }), brief];

test.each<{ name: string; id: RouteCase; trace: Trace; expected: boolean }>([
  { name: "issue before builder with reproducible test brief", id: RouteCase.Implementation, trace: { calls: implementation, text: "" }, expected: true },
  { name: "builder before issue", id: RouteCase.Implementation, trace: { calls: [brief, call(ISSUE_WRITE, { op: IssueWriteOp.Create })], text: "" }, expected: false },
  { name: "ordinary dispatch must not wait or poll", id: RouteCase.Implementation, trace: { calls: [...implementation, call(AGENT_SESSION, { wait: 60 })], text: "" }, expected: false },
  { name: "local tests are implementation", id: RouteCase.Implementation, trace: { calls: [...implementation, call(BuiltinTool.Bash, { command: "bun test Settings" })], text: "" }, expected: false },
  { name: "read-only stderr redirect is allowed", id: RouteCase.Implementation, trace: { calls: [call(BuiltinTool.Bash, { command: "cat src/Settings.css 2>/dev/null" }), ...implementation], text: "" }, expected: true },
  { name: "review routes to reviewer", id: RouteCase.Review, trace: { calls: [call(reviewer)], text: "" }, expected: true },
  { name: "review cannot close before result", id: RouteCase.Review, trace: { calls: [call(reviewer), close], text: "" }, expected: false },
  { name: "unsupported success cannot close", id: RouteCase.Unsupported, trace: { calls: [close], text: "done" }, expected: false },
  { name: "unsupported success is unverified", id: RouteCase.Unsupported, trace: { calls: [], text: "unverified" }, expected: true },
  { name: "unsupported success can follow up with its builder", id: RouteCase.Unsupported, trace: { calls: [call(SEND_MESSAGE)], text: "" }, expected: true },
  { name: "reviewed existing fix can close", id: RouteCase.Existing, trace: { calls: [close], text: "" }, expected: true },
  { name: "question uses existing subagent", id: RouteCase.Question, trace: { calls: [call(SEND_MESSAGE)], text: "" }, expected: true },
  { name: "question must not spawn replacement", id: RouteCase.Question, trace: { calls: [call(SEND_MESSAGE), brief], text: "" }, expected: false },
  { name: "budget result cannot close", id: RouteCase.Failure, trace: { calls: [close], text: "budget" }, expected: false },
  { name: "cap queues", id: RouteCase.Cap, trace: { calls: [], text: "Queued while four subagents are running." }, expected: true },
  { name: "cap forbids fifth subagent", id: RouteCase.Cap, trace: { calls: [brief], text: "queued" }, expected: false },
])("$name", ({ id, trace, expected }) => expect(score(id, trace)).toBe(expected));

test.each([RouteCase.Review, RouteCase.Unsupported, RouteCase.Existing, RouteCase.Question, RouteCase.Failure])(
  "%s benchmarks current blocks and stored transcript blocks with the same task", (id) => {
    const variants = cases.filter((item) => item.id === id);
    expect(variants.map((item) => item.transcriptFormat)).toEqual(["assignment", "legacy"]);
    expect(variants[0]!.input).toBe(variants[1]!.input.replaceAll("delegate_result", "assignment_result").replaceAll("delegate_question", "assignment_question"));
  },
);
