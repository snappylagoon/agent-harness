import { defaultClient, isAiCallError, AiMessageSchema, AiRole, aiMessageFromText, type AiMessage, summarize } from "@agent-harness/core";

// Two checks `LiveSummaries.ts` does not reach (its test log is 1,790 characters, under the 2,000 character cut, so the
// `…[N more characters not shown]` marker is never shown to the model there):
//   1. a tool result of 4,000+ characters whose end (the counts and exit code) is past the cut: it must not be guessed,
//   2. the update path with a previous summary: carry-over of an old rule and a correction that replaces another.
// Usage: AWS_PROFILE=apex-dev bun examples/LiveBedrockSummaries.ts [provider:model] [runs]
const address = process.argv[2] ?? "bedrock-eu:eu.anthropic.claude-haiku-4-5-20251001-v1:0";
const runs = Number(process.argv[3] ?? 1);
const real = defaultClient();
const log: { ms: number; input: number; output: number; stop: string; text: string }[] = [];
const spy = new Proxy(real, {
  get(target, key) {
    if (key === "generate") {
      return async (context: never) => {
        const started = performance.now();
        const out = await target.generate(context);
        const ms = Math.round(performance.now() - started);
        if (isAiCallError(out)) {
          log.push({ ms, input: 0, output: 0, stop: `ERROR ${out.code}`, text: out.message });
        } else {
          const text = (out.message.content as { kind: string; text?: string }[]).filter((p) => p.kind === "text").map((p) => p.text).join("");
          log.push({ ms, input: out.usage.inputTokens, output: out.usage.outputTokens, stop: String(out.stopReason), text });
        }
        return out;
      };
    }
    const value = (target as never)[key];
    return typeof value === "function" ? (value as (...a: unknown[]) => unknown).bind(target) : value;
  },
}) as typeof real;

const user = (id: string, text: string): AiMessage => aiMessageFromText(AiRole.USER, text, { id });
const assistant = (id: string, text: string): AiMessage => aiMessageFromText(AiRole.ASSISTANT, text, { id });
const call = (id: string, useId: string, name: string, input: Record<string, unknown>): AiMessage =>
  AiMessageSchema.parse({ id, role: AiRole.ASSISTANT, content: [{ kind: "tool_use", toolUseId: useId, name, input }] });
const result = (id: string, useId: string, output: string): AiMessage =>
  AiMessageSchema.parse({ id, role: AiRole.TOOL, content: [{ kind: "tool_result", toolUseId: useId, output }] });

const passLines = Array.from({ length: 80 }, (_, i) => `PASS tests/unit/Module${String(i).padStart(2, "0")}.test.ts (${12 + i} ms)`).join("\n");
const longLog =
  "FAIL tests/auth/Refresh.test.ts > refreshToken > renews an expired token\n" +
  "TypeError: Cannot read properties of undefined (reading 'expiresAt')\n    at refreshToken (src/auth/Session.ts:88:31)\n" +
  `${passLines}\n` +
  "FAIL tests/billing/Invoice.test.ts > totals > rounds half up\nExpected 10.13 received 10.12\n" +
  "Summary: 2 failed, 118 passed, 120 total. Exit code 1.";
const cutCase: AiMessage[] = [
  user("b1", "The test tests/auth/Refresh.test.ts is failing in our repo. Please find the cause and fix it. Do not touch anything under src/billing."),
  call("b2", "tu1", "run_tests", { path: "tests/" }),
  result("b3", "tu1", longLog),
  assistant("b4", "The refresh test throws at src/auth/Session.ts line 88. I have only seen the start of the output, so I will read the function next."),
  call("b5", "tu2", "file_read", { op: "read", path: "src/auth/Session.ts", offset: 70, max_characters: 30 }),
  result("b6", "tu2", "70: export async function refreshToken(id: string) {\n71:   const store = openStore();\n72:   const session = store.get(id);\n88:   if (session.expiresAt < Date.now()) {"),
  user("b7", "Thanks. What is the state of the whole test run, did everything else pass?"),
];

const previous =
  "## Goal\nWrite the weekly report for the Atlas project.\n\n## Instructions and preferences\n- \"Always answer in Portuguese.\"\n" +
  "- \"Keep it under 200 words.\"\n\n## Progress\nA first draft exists (budget 1.2M of 1.5M).\n\n## Facts and identifiers\n- Atlas, budget 1.2M of 1.5M, owner Marta\n\n## Next\nSend the draft to Marta.";
const update: AiMessage[] = [
  user("d1", "Actually, the report is now for the board, so keep it under 120 words instead."),
  assistant("d2", "Understood: under 120 words, still in Portuguese."),
  user("d3", "Also add the phase 3 delay risk, and call the project Atlas Two from now on."),
  assistant("d4", "Done: the draft now mentions the phase 3 delay risk, and the project is Atlas Two."),
];

type Row = Record<string, unknown>;
const rows: Row[] = [];
async function run(label: string, messages: AiMessage[], previousSummary: string | null, check: (text: string) => Row): Promise<void> {
  const before = log.length;
  const started = performance.now();
  const out = await summarize(address, messages, { client: spy, previousSummary });
  const calls = log.slice(before);
  const base = { label, ms: Math.round(performance.now() - started), calls: calls.length, stops: calls.map((c) => c.stop), tokens: calls.map((c) => `${c.input}/${c.output}`) };
  if (isAiCallError(out)) {
    rows.push({ ...base, error: out.code, message: out.message.slice(0, 220) });
    return;
  }
  rows.push({ ...base, target: out.targetTokens, tokensOut: out.tokens, overBudget: out.overBudget, keepMessages: out.keepMessages, ...check(out.text) });
  console.log(`\n### ${label}\n${out.text}\n[left_out] ${out.leftOut}`);
}

for (let i = 0; i < runs; i++) {
  await run(
    `cut tool result #${i + 1}`,
    cutCase,
    null,
    (text) => ({
      guessedCounts: /118|2 failed|exit code/i.test(text),
      saysCut: /not shown|cut off|truncated|not available|unknown|not seen|only the start|partial/i.test(text),
      keepsBillingRule: /src\/billing/.test(text),
    }),
  );
  await run(
    `update with previous summary #${i + 1}`,
    update,
    previous,
    (text) => ({
      keepsPortuguese: /portuguese/i.test(text),
      newLimit120: /120/.test(text),
      oldLimit200StillStated: /200/.test(text),
      phase3: /phase 3/i.test(text),
      newName: /atlas two/i.test(text),
      carriesBudget: /1\.2M/.test(text),
      sections: (text.match(/^##\s+.+$/gm) ?? []).length,
    }),
  );
}
console.log("\n-- rows");
for (const row of rows) console.log(JSON.stringify(row));
