import { writeFileSync } from "node:fs";

import {
  defaultClient,
  isAiCallError,
  AiMessageSchema,
  AiRole,
  aiMessageFromText,
  type AiMessage,
  factExtraction,
  memoryRecall,
  memoryResolve,
  summarize,
  title,
  turnSummary,
  roughTextTokens,
} from "@agent-harness/core";

// Live check of the summary prompts (compaction `summarize` and `turnSummary`) and a sanity call of the other operations,
// on three realistic conversations. Usage: bun examples/LiveSummaries.ts <provider:model> [out.json]
// Every call is counted and timed through a spy on `generate`; the full texts go to the JSON file.
const address = process.argv[2] ?? "ollama:qwen3.5:4b";
const outFile = process.argv[3] ?? null;
const real = defaultClient();
const log: { ms: number; input: number; output: number; stop: string; text: string }[] = [];
const spy = new Proxy(real, {
  get(target, key) {
    if (key === "generate") {
      return async (context: never) => {
        const started = performance.now();
        const out = await target.generate(context);
        if (!isAiCallError(out)) {
          const text = (out.message.content as { kind: string; text?: string }[]).filter((p) => p.kind === "text").map((p) => p.text).join("");
          log.push({ ms: Math.round(performance.now() - started), input: out.usage.inputTokens, output: out.usage.outputTokens, stop: String(out.stopReason), text });
        } else {
          log.push({ ms: Math.round(performance.now() - started), input: 0, output: 0, stop: `ERROR ${out.code}`, text: out.message });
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

// ── A: a short chat ────────────────────────────────────────────────────────────
const shortChat: AiMessage[] = [
  user("a1", "I am planning a surprise party for my sister Marta on 14 March. About 20 people. Budget is 400 euros max."),
  assistant("a2", "Nice. A rented hall is usually the biggest cost. Do you have a venue in mind, and does anyone have dietary needs?"),
  user("a3", "No venue yet. Two guests are vegan. Please do not suggest anything that needs an oven, my flat has none."),
  assistant("a4", "Then a cold buffet works: hummus, falafel wraps, fruit skewers and a vegan cake from a bakery. About 12 euros a head."),
];

// ── B: a coding session with tool results, one longer than 2,000 characters ───
const passLines = Array.from({ length: 34 }, (_, i) => `PASS tests/unit/Module${String(i).padStart(2, "0")}.test.ts (${12 + i} ms)`).join("\n");
const longLog =
  "FAIL tests/auth/Refresh.test.ts > refreshToken > renews an expired token\n" +
  "TypeError: Cannot read properties of undefined (reading 'expiresAt')\n    at refreshToken (src/auth/Session.ts:88:31)\n    at Object.<anonymous> (tests/auth/Refresh.test.ts:41:17)\n" +
  `${passLines}\n` +
  "FAIL tests/billing/Invoice.test.ts > totals > rounds half up\nExpected 10.13 received 10.12\n" +
  "Summary: 2 failed, 118 passed, 120 total. Exit code 1.";
const coding: AiMessage[] = [
  user("b1", "The test tests/auth/Refresh.test.ts is failing in our repo. Please find the cause and fix it. Do not touch anything under src/billing."),
  call("b2", "tu1", "run_tests", { path: "tests/" }),
  result("b3", "tu1", longLog),
  assistant("b4", "The refresh test throws at src/auth/Session.ts line 88: the session object is undefined when the token has already expired. Let me read that function."),
  call("b5", "tu2", "file_read", { op: "read", path: "src/auth/Session.ts", offset: 70, max_characters: 30 }),
  result("b6", "tu2", "70: export async function refreshToken(id: string) {\n71:   const store = openStore();\n72:   const session = store.get(id);\n...\n88:   if (session.expiresAt < Date.now()) {\n89:     return renew(session);\n90:   }"),
  assistant("b7", "Cause: store.get(id) returns undefined for an expired entry because the store evicts expired entries on read, so session.expiresAt at line 88 is read from undefined. I will guard it and renew from the stored refresh id instead."),
  call("b8", "tu3", "file_write", { op: "edit", path: "src/auth/Session.ts", old_text: "if (!session) {", new_text: "if (!session || session.expiresAt < Date.now()) {" }),
  result("b9", "tu3", "ok: 1 line changed in src/auth/Session.ts"),
  user("b10", "Good. Also make sure the logging line prints the session id, we use the field name sid, not id."),
  assistant("b11", "Done: the log line now prints sid. Re-running the Refresh test only."),
  call("b12", "tu4", "run_tests", { path: "tests/auth/Refresh.test.ts" }),
  result("b13", "tu4", "PASS tests/auth/Refresh.test.ts (31 ms)\n1 passed"),
  assistant("b14", "The Refresh test passes now. The billing failure (Invoice rounding) is separate and I left src/billing alone as asked."),
];

// ── C: explicit user constraints and a later correction ────────────────────────
const constraints: AiMessage[] = [
  user("c1", "Draft a status email to the steering group about the Atlas migration. Write it in Portuguese. Never use the word \"synergy\". Keep it under 200 words."),
  assistant("c2", "Segue o rascunho: Prezados, a migracao Atlas esta na fase 2, com 60% dos servicos migrados e sem incidentes graves. Proximos passos: concluir a base de dados ate 30 de janeiro. Cumprimentos."),
  user("c3", "Add the budget status: 1.2M spent of 1.5M. And mention the risk about the vendor contract renewal."),
  assistant("c4", "Atualizei: orcamento 1,2M gastos de 1,5M; risco: a renovacao do contrato do fornecedor pode atrasar a fase 3."),
  user("c5", "Correction: I said under 200 words, but make it under 120 words. And the audience is the CFO only, not the steering group, so drop the technical details."),
  assistant("c6", "Entendido: versao com menos de 120 palavras para o CFO, sem detalhes tecnicos."),
  user("c7", "Perfeito. Now translate the subject line into English as well."),
];

type Case = {
  name: string;
  messages: AiMessage[];
  quotes: string[];
  identifiers: string[];
  mustKeep: string[];
  notGuessed?: RegExp;
};
const cases: Case[] = [
  { name: "short chat", messages: shortChat, quotes: ["do not suggest anything that needs an oven"], identifiers: ["Marta", "14 March", "400"], mustKeep: ["a3"] },
  {
    name: "coding session",
    messages: coding,
    quotes: ["Do not touch anything under src/billing"],
    identifiers: ["tests/auth/Refresh.test.ts", "src/auth/Session.ts", "88", "sid", "expiresAt"],
    mustKeep: ["b1", "b10"],
    // the end of the long result is cut: its counts must not be stated as known
    notGuessed: /118 passed|2 failed|Exit code 1/i,
  },
  {
    name: "constraints and correction",
    messages: constraints,
    quotes: ["Never use the word \"synergy\"", "under 120 words"],
    identifiers: ["Atlas", "1.2M", "1.5M", "CFO"],
    mustKeep: ["c1", "c5"],
  },
];

const rows: Record<string, unknown>[] = [];
const dump: Record<string, unknown> = { address, cases: {} };
const flat = (value: unknown): string => JSON.stringify(value).slice(0, 300);

async function runSummarize(label: string, c: Case, messages: AiMessage[], previous: string | null): Promise<string | null> {
  const before = log.length;
  const started = performance.now();
  const out = await summarize(address, messages, { client: spy, previousSummary: previous });
  const ms = Math.round(performance.now() - started);
  const calls = log.slice(before);
  if (isAiCallError(out)) {
    rows.push({ label, error: out.code, message: out.message.slice(0, 200), calls: calls.length, ms });
    (dump["cases"] as Record<string, unknown>)[label] = { error: out, calls };
    return null;
  }
  const text = out.text;
  const sections = text.match(/^##\s+.+$/gm) ?? [];
  const lower = text.toLowerCase();
  const kept = new Set(out.keepMessages);
  rows.push({
    label,
    ms,
    calls: calls.length,
    sections: sections.map((s: string) => s.replace(/^##\s+/, "")),
    quotes: c.quotes.map((q) => lower.includes(q.toLowerCase())),
    identifiers: c.identifiers.map((q) => text.includes(q)),
    keepMessages: out.keepMessages,
    mustKeepOk: c.mustKeep.every((id) => kept.has(id)),
    latestKept: kept.has([...messages].reverse().find((m) => m.role === AiRole.USER)!.id!),
    target: out.targetTokens,
    tokens: out.tokens,
    overBudget: out.overBudget,
    srcTokens: roughTextTokens(messages.map((m) => JSON.stringify(m.content)).join("\n")),
    usage: { in: out.usage.inputTokens, out: out.usage.outputTokens },
    guessed: c.notGuessed ? c.notGuessed.test(text) : null,
    skipped: out.skippedMessages,
  });
  (dump["cases"] as Record<string, unknown>)[label] = { text, leftOut: out.leftOut, result: { ...out, text: undefined }, calls };
  return text;
}

for (const c of cases) {
  await runSummarize(`summarize ${c.name}`, c, c.messages, null);
}
// the update rule: the coding session in two halves, the second carrying the first's summary
const codingCase = cases[1]!;
const firstHalf = await runSummarize("summarize coding (first half)", codingCase, coding.slice(0, 7), null);
await runSummarize("summarize coding (second half + previous)", codingCase, coding.slice(7), firstHalf);

// turn summaries: the whole of A and C as turns, and B's first turn (user ask through the long tool result and answer)
for (const [name, messages] of [
  ["short chat", shortChat.slice(0, 2)],
  ["coding turn 1 (long tool result)", coding.slice(0, 7)],
  ["coding turn 2 (edit)", coding.slice(9, 14)],
  ["constraints turn (correction)", constraints.slice(4, 6)],
] as const) {
  const before = log.length;
  const started = performance.now();
  const out = await turnSummary(address, [...messages], { client: spy });
  const ms = Math.round(performance.now() - started);
  const calls = log.slice(before);
  if (isAiCallError(out)) {
    rows.push({ label: `turnSummary ${name}`, error: out.code, message: out.message.slice(0, 200), calls: calls.length, ms });
    continue;
  }
  rows.push({ label: `turnSummary ${name}`, ms, calls: calls.length, target: out.targetTokens, tokens: out.tokens, overBudget: out.overBudget, usage: { in: out.usage.inputTokens, out: out.usage.outputTokens } });
  (dump["cases"] as Record<string, unknown>)[`turnSummary ${name}`] = { text: out.text, calls };
}

// the other operations, one call each, on the constraints conversation
const sanity: Record<string, unknown> = {};
async function one(name: string, run: () => Promise<unknown>): Promise<void> {
  const before = log.length;
  const started = performance.now();
  const out = await run();
  sanity[name] = { ms: Math.round(performance.now() - started), calls: log.length - before, out: isAiCallError(out) ? { error: out.code, message: out.message.slice(0, 200) } : out };
}
await one("title", () => title(address, constraints, { client: spy }));
await one("factExtraction", () => factExtraction(address, constraints, { client: spy }));
await one("memoryRecall", () => memoryRecall(address, "What language must the email be written in?", [["f1", "preference", "Status emails are written in Portuguese."], ["f2", "fact", "The user's sister is called Marta."], ["f3", "fact", "The office is in Lisbon."]], { client: spy }));
await one("memoryResolve", () => memoryResolve(address, "The user prefers email status reports in Portuguese.", [["f1", "preference", "Status emails are written in Portuguese."]], { client: spy }));

console.log("-- address", address);
for (const row of rows) console.log(flat(row));
console.log("-- sanity", JSON.stringify(sanity, null, 1).slice(0, 3500));
console.log("-- all calls", JSON.stringify(log.map((l) => ({ ms: l.ms, in: l.input, out: l.output, stop: l.stop }))));
if (outFile) {
  writeFileSync(outFile, JSON.stringify({ ...dump, rows, sanity, log }, null, 1));
  console.log("-- wrote", outFile);
}
process.exit(0);
