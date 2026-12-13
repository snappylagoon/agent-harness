// Explicit opt-in, bounded verification of the shipped three-model catalogue. Never prints headers or credentials.
import { AiMessageSchema, AiRole, AiToolSchema, aiMessageFromText, aiMessageText, defaultClient, isAiCallError } from "@agent-harness/core";
import type { AiMessage, AiTurn, AiReasoningEffort } from "@agent-harness/core";

if (!process.argv.includes("--live")) throw new Error("Pass --live to authorize the bounded provider calls.");
const started = Date.now();
const elapsed = () => Date.now() - started;
const total = setTimeout(() => { console.log(`STALE: live verification total (${elapsed()} ms)`); process.exit(1); }, 180_000);
const originalFetch = globalThis.fetch;
globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
  if (typeof init?.body === "string") {
    const body = JSON.parse(init.body);
    console.log(JSON.stringify({ elapsedMs: elapsed(), emitted: { model: body.model, reasoning: body.reasoning, thinking: body.thinking, reasoning_effort: body.reasoning_effort, stream: body.stream,
      assistantReplay: (body.messages ?? []).filter((message: { role: string }) => message.role === "assistant").map((message: Record<string, unknown>) => ({ reasoningDetails: Array.isArray(message.reasoning_details) ? message.reasoning_details.length : 0, reasoningContent: typeof message.reasoning_content === "string" && message.reasoning_content.length > 0 })) } }));
  }
  return originalFetch(input, init);
}) as typeof fetch;

const client = defaultClient();
const echo = AiToolSchema.parse({ name: "echo", description: "Return the given word.", inputSchema: { type: "object", properties: { word: { type: "string" } }, required: ["word"] } });

async function call(address: string, effort: AiReasoningEffort, messages: AiMessage[], tools = false): Promise<AiTurn> {
  const before = Date.now();
  console.log(JSON.stringify({ elapsedMs: elapsed(), start: address, localEffort: effort, tools }));
  let deltas = 0;
  const work = client.text(address, messages, { reasoning: effort, maxOutputTokens: 2048, stream: tools, ...(tools ? { tools: [echo] } : {}) })
    .onStarted((event) => { console.log(JSON.stringify({ providerId: event.providerId, address: event.address })); })
    .onDelta(() => { deltas++; });
  const timer = setTimeout(() => { console.log(`STALE: ${address}/${effort}`); work.cancel("verification timeout"); }, 30_000);
  try {
    const result = await work;
    if (isAiCallError(result)) {
      // Error messages can contain echoed requests; redact known credential values before reporting the provider refusal.
      let message = result.message;
      for (const name of ["DEEPSEEK_API_KEY", "OPENROUTER_API_KEY"]) {
        const key = process.env[name];
        if (key) message = message.replaceAll(key, "[redacted]");
      }
      throw new Error(`${result.code}: ${message}`);
    }
    console.log(JSON.stringify({ elapsedMs: elapsed(), address, localEffort: effort, durationMs: Date.now() - before, stop: result.stopReason, deltas,
      answer: aiMessageText(result.message).slice(0, 40), outputTokens: result.usage.outputTokens,
      reasoningBlocks: result.message.content.filter((part) => part.kind === "reasoning").length }));
    return result;
  } finally { clearTimeout(timer); }
}

try {
  for (const model of process.argv.includes("--continuation-only") ? [] : ["deepseek:deepseek-flash", "deepseek:deepseek-v4-pro"]) {
    for (const effort of ["off", "low", "medium", "xhigh"] as const) {
      await call(model, effort, [aiMessageFromText(AiRole.USER, "What is 17 times 23? Reply with just the number.")]);
    }
  }
  const model = "openrouter:openai/gpt-6-luna";
  const prompt = aiMessageFromText(AiRole.USER, "Determine whether 17*23 + 29*31 equals 1290 before calling the tool. Use echo exactly once with word OK if true, WRONG otherwise, then answer with the tool's returned word.");
  const first = await call(model, "high", [prompt], true);
  const tool = first.message.content.find((part) => part.kind === "tool_use");
  if (!tool || tool.kind !== "tool_use") throw new Error("Luna did not call echo; continuation unverified");
  if (!first.message.content.some((part) => part.kind === "reasoning")) throw new Error("Luna returned no reasoning block; reasoning replay unverified");
  const word = (tool.input as { word?: unknown }).word;
  if (word !== "OK") throw new Error("Luna echo argument did not match the arithmetic check");
  const result = AiMessageSchema.parse({ role: AiRole.TOOL, content: [{ kind: "tool_result", toolUseId: tool.toolUseId, output: word, isError: false }] });
  const second = await call(model, "high", [prompt, first.message, result], true);
  if (!aiMessageText(second.message).includes("OK")) throw new Error("Luna continuation did not return OK");
  // Remaining distinct Luna wire levels; Off was also verified in the prior defaults report.
  for (const effort of process.argv.includes("--continuation-only") ? [] : ["low", "medium", "xhigh"] as const) {
    await call(model, effort, [aiMessageFromText(AiRole.USER, "What is 17 times 23? Reply with just the number.")]);
  }
} finally {
  clearTimeout(total);
  globalThis.fetch = originalFetch;
}
