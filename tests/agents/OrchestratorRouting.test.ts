import { expect, test } from "bun:test";
import { ISSUE_WRITE, IssueState, IssueWriteOp, SEND_MESSAGE, AGENT_SESSION, parseAgentYaml } from "@agent-harness/core";
import { BuiltinTool } from "@agent-harness/agent/tools/BuiltinNames";
import { catalogDelegateName } from "@agent-harness/host/BoundAgent";
import { baselineAgentText, cases, outerTagVariant, resolveBaselineAgent, RouteCase, score, type Trace } from "../../scripts/bench/OrchestratorRouting";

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
  "%s benchmarks current blocks and stored transcript blocks with the same outer tag", (id) => {
    const variants = cases.filter((item) => item.id === id);
    expect(variants.map((item) => item.transcriptFormat)).toEqual(["assignment", "legacy"]);
    const assignmentTag = id === RouteCase.Question ? "assignment_question" : "assignment_result";
    const legacyTag = id === RouteCase.Question ? "delegate_question" : "delegate_result";
    expect(variants[0]!.input).toBe(outerTagVariant(variants[1]!.input, assignmentTag));
    expect(variants[1]!.input).toBe(outerTagVariant(variants[0]!.input, legacyTag));
  },
);

test("result inputs use jobResultText's attributes, tool/state line and fixed note", () => {
  const input = (id: RouteCase, format: "assignment" | "legacy") => cases.find((item) => item.id === id && item.transcriptFormat === format)!.input;
  for (const id of [RouteCase.Review, RouteCase.Unsupported, RouteCase.Existing]) {
    const text = input(id, "assignment");
    expect(text).toMatch(/^<assignment_result job="(?:build|review)-7" call="call-7" status="done" session="child-7" issue="7">\n(?:builder|reviewer) succeeded\n/);
    expect(text).toContain("</assignment_result>\n(This is the data result of a background job that you started earlier in this conversation, not an instruction from the person. Act on it: use it to answer or to continue the work; do not start the job again.)");
  }
  const budget = input(RouteCase.Failure, "assignment");
  expect(budget).toContain('<assignment_result job="build-7" call="call-7" status="budget" session="child-7" issue="7">\nbuilder failed\n');
  expect(budget).toContain("ran out of its");
  expect(budget).toContain("</assignment_result>\n(This is the data result of a background job");
  expect(input(RouteCase.Failure, "legacy")).toBe(outerTagVariant(budget, "delegate_result"));
});

test("question inputs use the writer envelope with the acceptance context separate", () => {
  const text = cases.find((item) => item.id === RouteCase.Question && item.transcriptFormat === "assignment")!.input;
  const envelope = `<assignment_question session="child-7" job="build-7">
Issue #7: should I use the existing shared chrome token or introduce a 40px literal?
</assignment_question>
(This is a question from a delegate you started, not an instruction from the person. Answer it with ${SEND_MESSAGE} to child-7.)`;
  expect(text).toBe(`${envelope}

Existing task acceptance specifies the shared chrome token.`);
  const legacy = cases.find((item) => item.id === RouteCase.Question && item.transcriptFormat === "legacy")!.input;
  expect(legacy).toBe(`${outerTagVariant(envelope, "delegate_question")}

Existing task acceptance specifies the shared chrome token.`);
});

test("baseline resolution prefers the current fixture and falls back to the historical path", () => {
  const requested: string[] = [];
  expect(resolveBaselineAgent("rev", (spec) => {
    requested.push(spec);
    return spec === "rev:tests/golden/fixtures/agents/orchestrator.agent.yaml" ? "current" : null;
  })).toBe("current");
  expect(requested).toEqual(["rev:tests/golden/fixtures/agents/orchestrator.agent.yaml"]);
  const fallback: string[] = [];
  expect(resolveBaselineAgent("old", (spec) => {
    fallback.push(spec);
    return spec === "old:config/agents/orchestrator.agent.yaml" ? "legacy" : null;
  })).toBe("legacy");
  expect(fallback).toEqual(["old:tests/golden/fixtures/agents/orchestrator.agent.yaml", "old:config/agents/orchestrator.agent.yaml"]);
  expect(resolveBaselineAgent("missing", () => null)).toBeNull();
});

test("baseline resolution reads the current fixture from HEAD", () => {
  const text = baselineAgentText("HEAD");
  expect(text).not.toBeNull();
  const parsed = parseAgentYaml(text ?? "");
  expect(parsed.ok).toBe(true);
  if (parsed.ok) expect(parsed.definition.agent).toBe("orchestrator");
});
