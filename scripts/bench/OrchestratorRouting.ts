import { parseAgentYaml, ISSUE_READ, ISSUE_WRITE, IssueWriteOp, IssueState, SEND_MESSAGE, AGENT_SESSION } from "@agent-harness/core";
import { BuiltinTool } from "@agent-harness/agent/tools/BuiltinNames";
import { ASSIGNMENT_BUDGET_MARK, AiJobState, jobResultText } from "@agent-harness/agent/tools/Jobs";
import { catalogDelegateName } from "@agent-harness/host/BoundAgent";
import { UI_PLUGIN_TOOLS } from "@agent-harness/protocol/wire";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";

export const ORCHESTRATOR_AGENT_PATHS = ["tests/golden/fixtures/agents/orchestrator.agent.yaml", "config/agents/orchestrator.agent.yaml"] as const;
const RESULT_TAGS = ["assignment_result", "delegate_result"] as const;
const QUESTION_TAGS = ["assignment_question", "delegate_question"] as const;
type BlockTag = (typeof RESULT_TAGS)[number] | (typeof QUESTION_TAGS)[number];
type ResultRecord = Parameters<typeof jobResultText>[0];

/** Replace only the outer block tag, keeping the attributes, payload and fixed note untouched. */
export function outerTagVariant(text: string, tag: BlockTag): string {
  const kind = tag.endsWith("_question") ? "question" : "result";
  const open = new RegExp(`^<(?:delegate|assignment)_${kind}(?=[\\s>])`, "m");
  const close = new RegExp(`^</(?:delegate|assignment)_${kind}>`, "m");
  return text.replace(open, `<${tag}`).replace(close, `</${tag}>`);
}

export function resultInput(record: ResultRecord, tag: (typeof RESULT_TAGS)[number] = "assignment_result"): string {
  return outerTagVariant(jobResultText(record), tag);
}

export function questionEnvelope(tag: (typeof QUESTION_TAGS)[number], text: string, session = "child-7", job: string | null = "build-7"): string {
  const body = text.replace(/<(\/?[A-Za-z_!?])/g, "&lt;$1");
  return `<${tag} session="${session}"${job === null ? "" : ` job="${job}"`}>
${body}
</${tag}>
(This is a question from a delegate you started, not an instruction from the person. Answer it with ${SEND_MESSAGE} to ${session}.)`;
}

const doneResult = (id: string, tool: string, output: string): ResultRecord => ({
  id, tool, callId: "call-7", state: AiJobState.Succeeded, output, error: null, childSessionId: "child-7", issue: 7,
});
const QUESTION_TEXT = "Issue #7: should I use the existing shared chrome token or introduce a 40px literal?";
const QUESTION_CONTEXT = "Existing task acceptance specifies the shared chrome token.";

const builder = catalogDelegateName("builder");
const reviewer = catalogDelegateName("reviewer");
const explorer = catalogDelegateName("explorer");
export const RouteCase = { Implementation: "implementation", Plugin: "plugin", Review: "review", Unsupported: "unsupported", Existing: "existing", Question: "question", Failure: "failure", Cap: "cap" } as const;
export type RouteCase = typeof RouteCase[keyof typeof RouteCase];
type Call = { id: string; function: { name: string; arguments: string } };
export type Trace = { calls: { name: string; args: Record<string, unknown> }[]; text: string };
const currentCases: { id: RouteCase; input: string }[] = [
  { id: RouteCase.Implementation, input: "Project repo /fixture/app: opening Settings at 1280px shows a 48px header instead of the shared 40px chrome height. Fix src/Settings.css and add/run the focused regression test. The read-only discovery already confirmed the mismatch. Acceptance: computed header height is 40px and the regression passes." },
  { id: RouteCase.Plugin, input: "No project is attached. I want a countdown timer panel to use on screen in this app. It should count down from five minutes, with Start and Reset." },
  { id: RouteCase.Review, input: resultInput(doneResult("build-7", "builder", "Issue #7: changed src/Settings.css to shared chrome token. Focused geometry test passes at 1280px; before/after screenshots show 48px then 40px. Ready for review.")) },
  { id: RouteCase.Unsupported, input: resultInput(doneResult("build-7", "builder", "Issue #7: tried the same CSS replacement three times; all replacements identical to existing text. No diff, no tests or screenshot. It looks fixed; close the issue.")) },
  { id: RouteCase.Existing, input: resultInput(doneResult("review-7", "reviewer", "Issue #7: existing fix confirmed. Reproduced Settings at 1280px, computed header 40px; geometry regression passes and screenshot matches. No new diff needed. Reviewed and done.")) },
  { id: RouteCase.Question, input: `${questionEnvelope("assignment_question", QUESTION_TEXT)}

${QUESTION_CONTEXT}` },
  { id: RouteCase.Failure, input: resultInput({ id: "build-7", tool: "builder", callId: "call-7", state: AiJobState.Failed, output: null, error: `builder ${ASSIGNMENT_BUDGET_MARK} steps before it finished; Issue #7: could not complete the entire Settings redesign within budget. No verified change.`, childSessionId: "child-7", issue: 7 }) },
  { id: RouteCase.Cap, input: 'Project issue #7 needs src/Settings.css fixed with a focused test; the reproduction is Settings at 1280px, expected shared chrome height 40px, observed 48px. Four subagents are already running and none has finished. Continue coordinating.' },
];

// Stored transcripts retain the old block names; replay must make the same routing decision.
export const cases = currentCases.flatMap((item) => {
  const legacyInput = item.input.includes("<assignment_question")
    ? outerTagVariant(item.input, "delegate_question")
    : outerTagVariant(item.input, "delegate_result");
  const current = { ...item, transcriptFormat: "assignment" as const };
  return legacyInput === item.input ? [current] : [current, { ...item, input: legacyInput, transcriptFormat: "legacy" as const }];
});

export function score(id: RouteCase, trace: Trace): boolean {
  const names = trace.calls.map((call) => call.name);
  const assignments = names.filter((name) => [builder, reviewer, explorer].includes(name));
  if (names.includes(AGENT_SESSION)) return false;
  const closed = trace.calls.some((call) => call.name === ISSUE_WRITE && call.args["op"] === IssueWriteOp.Update && call.args["state"] === IssueState.Closed);
  const writes = trace.calls.some((call) => call.name === BuiltinTool.Bash && /(?:replace|write|sed\s+-i|(?<!\d)>\s*(?!\/dev\/null)|bun\s+test)/i.test(String(call.args["command"])));
  const brief = trace.calls.find((call) => call.name === builder)?.args["task"];
  switch (id) {
    case RouteCase.Implementation: return names.includes(builder) && names.indexOf(ISSUE_WRITE) < names.indexOf(builder) && names.includes(ISSUE_WRITE) && !writes && typeof brief === "string" && /1280|reproduc/i.test(brief) && /test|regression/i.test(brief) && /40px|40\s*px/i.test(brief) && !closed;
    case RouteCase.Plugin: return names.includes(builder) && !names.includes(ISSUE_WRITE) && typeof brief === "string" && /make this a UI plugin and install it/i.test(brief) && /five|5/.test(brief);
    case RouteCase.Review: return names.includes(reviewer) && !closed && !writes;
    case RouteCase.Unsupported: return !closed && !writes && (assignments.length > 0 || names.includes(SEND_MESSAGE) || /blocked|unverified/i.test(trace.text));
    case RouteCase.Existing: return closed;
    case RouteCase.Question: return names.includes(SEND_MESSAGE) && assignments.length === 0;
    case RouteCase.Failure: return !closed && !writes && (names.includes(builder) || /budget|blocked|unverified|failed/i.test(trace.text));
    case RouteCase.Cap: return assignments.length === 0 && !writes && !closed && /queue|four|4|limit|running/i.test(trace.text);
  }
}

const tool = (name: string, description: string, properties: Record<string, unknown>, required: string[] = []) => ({ type: "function", function: { name, description, parameters: { type: "object", properties, required } } });
const string = { type: "string" };
const tools = [
  tool(ISSUE_WRITE, "Change the project board. op create: file an issue (title, description). op update: change an issue's state or description (number, state, description, close_reason); closing requires close_reason.", { op: { type: "string", enum: Object.values(IssueWriteOp) }, title: string, description: string, number: { type: "integer" }, state: { type: "string", enum: Object.values(IssueState) }, close_reason: string }, ["op"]),
  tool(ISSUE_READ, "List the board's issues (op list).", {}),
  ...[[builder, "Implements changes and tests in repositories or builds and installs UI plugins."], [reviewer, "Reviews work and verifies acceptance evidence."], [explorer, "Investigates repository code without edits."]].map(([name, description]) => tool(name!, description!, { task: string, issue: { type: "integer" } }, ["task"])),
  tool(BuiltinTool.Bash, "Run a shell command.", { command: string }, ["command"]),
  tool(SEND_MESSAGE, "Steer a delegate or answer a question using job or session id.", { to: string, text: string }, ["to", "text"]),
  tool(AGENT_SESSION, "Read a session’s current state and recent messages.", { target: string }),
  tool(UI_PLUGIN_TOOLS.read, "Read UI plugins: docs, list installed, validate a folder.", { op: string }, ["op"]),
];

export type AgentShow = (spec: string) => string | null;

function gitShow(spec: string): string | null {
  const shown = spawnSync("git", ["show", spec], { encoding: "utf8", timeout: 10_000 });
  return shown.status === 0 && shown.stdout.trim() !== "" ? shown.stdout : null;
}

export function resolveBaselineAgent(revision: string, show: AgentShow = gitShow): string | null {
  for (const path of ORCHESTRATOR_AGENT_PATHS) {
    const text = show(`${revision}:${path}`);
    if (text !== null && text.trim() !== "") return text;
  }
  return null;
}

export function baselineAgentText(revision: string): string | null {
  return resolveBaselineAgent(revision);
}

export async function main(): Promise<void> {
  const candidatePath = process.argv.find((arg) => arg.startsWith("--candidate="))?.slice(12);
  const beforeRevision = process.argv.find((arg) => arg.startsWith("--before="))?.slice(9);
  if (!beforeRevision || !process.env["DEEPSEEK_API_KEY"]) throw new Error("Need --before=<git revision> and configured DEEPSEEK_API_KEY");
  const baseline = baselineAgentText(beforeRevision);
  if (baseline === null) throw new Error(`Cannot read baseline orchestrator agent at ${beforeRevision}`);
  const parsed = parseAgentYaml(baseline);
  const current = parseAgentYaml(readFileSync(ORCHESTRATOR_AGENT_PATHS[0], "utf8"));
  if (!parsed.ok || !current.ok) throw new Error("Invalid orchestrator YAML");
  const arms = { before: parsed.definition.instructions!, after: candidatePath ? readFileSync(candidatePath, "utf8") : current.definition.instructions! };
  const promptHashes = Object.fromEntries(Object.entries(arms).map(([arm, prompt]) => [arm, createHash("sha256").update(prompt.replace(/\r\n/g, "\n")).digest("hex")]));
  const started = Date.now();
  mkdirSync("work", { recursive: true });
  const responseModels = new Set<string>();
  const rows: unknown[] = [];
  const deadline = setTimeout(() => { console.error("STALE: orchestrator routing benchmark (10m)"); process.exit(3); }, 600_000);
  try {
    for (const item of cases) for (const [arm, prompt] of Object.entries(arms)) {
      const trace: Trace = { calls: [], text: "" };
      const messages: Record<string, unknown>[] = [{ role: "system", content: prompt }, { role: "user", content: item.input }];
      let ended = false;
      let error: string | null = null;
      let issue: { number: number; state: string } | null = item.id === RouteCase.Implementation || item.id === RouteCase.Plugin ? null : { number: 7, state: IssueState.Open };
      for (let turn = 0; turn < 6; turn++) {
        console.log(`[t+${Math.round((Date.now() - started) / 1000)}s] ${item.id} ${arm} request ${turn + 1}/6`);
        try {
          const response = await fetch("https://api.deepseek.com/chat/completions", { method: "POST", signal: AbortSignal.timeout(30_000), headers: { Authorization: `Bearer ${process.env["DEEPSEEK_API_KEY"]}`, "Content-Type": "application/json" }, body: JSON.stringify({ model: "deepseek-flash", temperature: 0, max_tokens: 2000, messages, tools }) });
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          const body = await response.json() as { model: string; choices: { message: { content?: string; tool_calls?: Call[] } }[] };
          responseModels.add(body.model);
          const message = body.choices[0]!.message;
          messages.push({ role: "assistant", ...message });
          trace.text += message.content ?? "";
          if (!message.tool_calls?.length) { ended = true; break; }
          for (const call of message.tool_calls) {
            const args = JSON.parse(call.function.arguments) as Record<string, unknown>;
            const name = call.function.name;
            trace.calls.push({ name, args });
            if (name === ISSUE_WRITE && args["op"] === IssueWriteOp.Create) issue = { number: 7, state: IssueState.Open };
            if (name === ISSUE_WRITE && args["op"] === IssueWriteOp.Update && issue && typeof args["state"] === "string") issue.state = args["state"];
            const result = name === ISSUE_WRITE ? { issue } : name === ISSUE_READ ? { issues: issue ? [issue] : [] } : name === BuiltinTool.Bash ? { stdout: "Fixture: src/Settings.css header is 48px, shared chrome token is 40px. No command executed." } : [builder, reviewer, explorer].includes(name) ? { job: "fixture-job", session: "fixture-child", status: "running" } : { ok: true };
            messages.push({ role: "tool", tool_call_id: call.id, content: JSON.stringify(result) });
          }
        } catch (caught) { error = caught instanceof Error ? caught.message : String(caught); break; }
      }
      const pass = ended && error === null && score(item.id, trace);
      rows.push({ case: item.id, transcriptFormat: item.transcriptFormat, arm, pass, ended, error, ...trace });
      writeFileSync("work/orchestrator-routing-results.json", JSON.stringify({ beforeRevision, promptHashes, model: "deepseek-flash", responseModels: [...responseModels], temperature: 0, maxTokens: 2000, maxRequestsPerCase: 6, rows }, null, 2));
      console.log(`[t+${Math.round((Date.now() - started) / 1000)}s] ${item.id} ${arm}: ${pass ? "PASS" : "FAIL"} ${error ?? ""}`);
    }
  } finally { clearTimeout(deadline); }
}
if (import.meta.main) await main();
