import {
  AiMessageSchema,
  AiRole,
  aiMessageFromText,
  aiMessageText,
  defaultClient,
  enabledProviderModels,
  AiToolSchema,
  bedrockRuntimeClient,
  isAiCallError,
  loadModelFiles,
  providerModelAddress,
} from "@agent-harness/core";
import type { AiCallError, AiTurn, AiMessage } from "@agent-harness/core";

// The live reasoning matrix: for every chat offering of the catalogue, (A) one tiny call at each reasoning level it declares,
// (B) a two-turn conversation with a tool call, and (C) the cross-model switch: turn 1 on model A, turn 2 on model B with
// turn 1's reasoning in the history. Every cell is `ok`, `refused` (with the provider's own words) or `skipped` (the account
// cannot call that model). Sequential, tiny prompts, a pause between calls; each call has its own timeout and the run a total
// one: a call that does not answer prints `STALE: <step>` and the run exits non-zero. Needs credentials (AWS_PROFILE, default root-dev).
//
//   AWS_PROFILE=root-dev bun run reasoning:matrix                  everything
//   bun run reasoning:matrix -- --only switch                      one section: levels | tools | switch
//   bun run reasoning:matrix -- --keys haiku55,glm53               only the offerings with these keys
//   bun run reasoning:matrix -- --json out.json                    the cells as JSON too

const CALL_TIMEOUT_MS = 90_000;
const TOTAL_TIMEOUT_MS = 20 * 60_000;
const PAUSE_MS = 1_000;
const MAX_OUTPUT = 2_000;
const ASK = "What is 17*23? Answer with just the number.";
const FOLLOW = "Now add 1 to that number. Answer with just the number.";

type Cell = { readonly section: string; readonly step: string; readonly status: "ok" | "refused" | "skipped"; readonly detail: string };

const started = Date.now();
const cells: Cell[] = [];
const seconds = (): string => `${((Date.now() - started) / 1000).toFixed(0).padStart(4)}s`;

function stale(step: string): never {
  console.log(`${seconds()}  STALE: ${step}`);
  process.exit(1);
}
const total = setTimeout(() => stale("total timeout"), TOTAL_TIMEOUT_MS);
total.unref();

const SKIP_WORDS = ["accessdenied", "not authorized", "resourcenotfound", "model identifier is invalid", "not supported in this region", "unknown_model", "provider_disabled", "don't have access", "no usable binding", "credentials"];

function record(section: string, step: string, status: Cell["status"], detail: string): void {
  cells.push({ section, step, status, detail });
  console.log(`${seconds()}  ${status.toUpperCase().padEnd(7)} ${section}/${step}  ${detail}`);
}

function classify(section: string, step: string, error: AiCallError): void {
  const text = `${error.code} ${error.message}`;
  const skipped = SKIP_WORDS.some((word) => text.toLowerCase().includes(word));
  record(section, step, skipped ? "skipped" : "refused", `${error.code}: ${error.message.replace(/\s+/g, " ").slice(0, 260)}`);
}

async function guarded<T>(step: string, work: { then: PromiseLike<T>["then"]; cancel?: (reason?: string) => void }): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      work.cancel?.("matrix timeout");
      reject(new Error("STALE"));
    }, CALL_TIMEOUT_MS);
  });
  try {
    return await Promise.race([Promise.resolve(work as PromiseLike<T>), timeout]);
  } catch (error) {
    if (error instanceof Error && error.message === "STALE") {
      stale(step);
    }
    throw error;
  } finally {
    clearTimeout(timer);
    await new Promise((resolve) => setTimeout(resolve, PAUSE_MS));
  }
}

function summary(message: AiMessage): string {
  const blocks = message.content.filter((part) => part.kind === "reasoning");
  const shape = blocks.map((part) => (part.kind === "reasoning" ? `${part.redactedData ? "redacted" : part.signature ? "signed" : "unsigned"}:${part.text.length}ch` : "")).join(",");
  return `reasoning[${blocks.length}${shape ? ` ${shape}` : ""}] answer=${JSON.stringify(aiMessageText(message).trim().slice(0, 24))}`;
}

const MULTIPLY = AiToolSchema.parse({
  name: "multiply",
  description: "Multiply two integers",
  inputSchema: { type: "object", properties: { a: { type: "integer" }, b: { type: "integer" } }, required: ["a", "b"] },
});

const args = process.argv.slice(2);
const flag = (name: string): string | null => {
  const at = args.indexOf(name);
  return at >= 0 ? (args[at + 1] ?? null) : null;
};
const only = flag("--only");
const keyFilter = flag("--keys")?.split(",") ?? null;

process.env["AWS_PROFILE"] ??= "root-dev";
process.env["AWS_REGION"] ??= "eu-west-1";
const files = loadModelFiles();
const offerings = enabledProviderModels(files).filter((model) => model.key !== undefined);
const client = defaultClient();
const address = new Map(offerings.map((model) => [model.key as string, providerModelAddress(model)]));

type Chat = { readonly key: string; readonly address: string; readonly efforts: readonly string[]; readonly mandatory: boolean };
const chats: Chat[] = [];
for (const model of offerings) {
  const key = model.key as string;
  const resolved = await client.resolve(providerModelAddress(model));
  if (isAiCallError(resolved) || !resolved.capabilities.output.modalities.has("text")) {
    continue;
  }
  const reasoning = resolved.capabilities.input.reasoning;
  chats.push({ key, address: providerModelAddress(model), efforts: [...reasoning.supportedEfforts].filter((e) => e !== "off"), mandatory: reasoning.mandatory });
}
const selected = chats.filter((chat) => keyFilter === null || keyFilter.includes(chat.key));
console.log(`${seconds()}  ${chats.length} chat offerings, ${selected.length} selected; profile ${process.env["AWS_PROFILE"]}`);

async function turn(section: string, step: string, to: string, messages: readonly AiMessage[], reasoning: string | undefined, tools = false, system?: string): Promise<AiTurn | null> {
  const options = { maxOutputTokens: MAX_OUTPUT, stream: false, ...(reasoning === undefined ? {} : { reasoning }), ...(tools ? { tools: [MULTIPLY] } : {}), ...(system === undefined ? {} : { system }) } as Record<string, unknown>;
  const call = client.text(to, [...messages], options);
  const result = await guarded<AiTurn | AiCallError>(`${section}/${step}`, call as never);
  if (isAiCallError(result)) {
    classify(section, step, result);
    return null;
  }
  return result as AiTurn;
}

// A. every level, one tiny call each
if (only === null || only === "levels") {
  for (const chat of selected) {
    const levels: (string | undefined)[] = chat.efforts.length > 0 ? [...chat.efforts, ...(chat.mandatory ? [] : ["off"])] : [undefined];
    for (const level of levels) {
      const step = `${chat.key}@${level ?? "default"}`;
      const result = await turn("levels", step, chat.address, [aiMessageFromText(AiRole.USER, ASK)], level);
      if (result !== null) {
        record("levels", step, "ok", summary(result.message));
      }
    }
  }
}

// B. two turns with a tool call, on each model that takes tools and reasons (or all, without reasoning)
if (only === null || only === "tools") {
  for (const chat of selected) {
    const level = chat.efforts.includes("medium") ? "medium" : chat.efforts[0];
    const step = `${chat.key}@${level ?? "default"}`;
    const first = await turn("tools", step, chat.address, [aiMessageFromText(AiRole.USER, "Use the multiply tool for 17 and 23, then state the result.")], level, true);
    if (first === null) {
      continue;
    }
    const call = first.message.content.find((part) => part.kind === "tool_use");
    if (call === undefined || call.kind !== "tool_use") {
      record("tools", step, "ok", `no tool call made; ${summary(first.message)}`);
      continue;
    }
    const history: AiMessage[] = [
      aiMessageFromText(AiRole.USER, "Use the multiply tool for 17 and 23, then state the result."),
      first.message,
      AiMessageSchema.parse({ role: AiRole.TOOL, content: [{ kind: "tool_result", toolUseId: call.toolUseId, output: "391", isError: false }] }),
    ];
    const second = await turn("tools", `${step} +result`, chat.address, history, level, true);
    if (second !== null) {
      record("tools", `${step} +result`, "ok", `turn1 ${summary(first.message)}; turn2 ${summary(second.message)}`);
    }
  }
}

// C. the model switch: turn 1 on A, then turn 2 on B with A's answer (reasoning included) in the history
const SWITCHES: readonly [string, string | undefined, string, string | undefined][] = [
  ["glm53", undefined, "haiku55", "medium"],
  ["haiku55", "medium", "glm53", undefined],
  // Claude thinks reliably only at the top efforts (or on the older generations): these cells carry a signed block across.
  ["haiku55", "max", "glm53", undefined],
  ["sonnet55", "max", "kimik3", undefined],
  ["sonnet55", "max", "grok47", undefined],
  ["haiku55", "max", "haiku55", "low"],
  ["sonnet55", "max", "haiku45", "high"],
  ["sonnet46", "high", "haiku55", "max"],
  ["haiku45", "high", "glm53", undefined],
  ["sonnet55", "medium", "kimik3", undefined],
  ["kimik3", undefined, "sonnet55", "medium"],
  ["grok47", undefined, "haiku55", "medium"],
  ["glm53", undefined, "sonnet46", "medium"],
  ["haiku55", "medium", "haiku55", "low"],
  ["haiku55", "medium", "sonnet55", "medium"],
  ["sonnet55", "high", "haiku45", "medium"],
  ["haiku45", "medium", "sonnet55", "medium"],
  ["haiku45", "high", "haiku45", "low"],
  ["sonnet46", "medium", "sonnet46", "off"],
  ["sonnet46", "off", "sonnet46", "medium"],
  ["haiku45", "medium", "haiku45", "off"],
  ["deepseek32", undefined, "haiku55", "medium"],
  ["haiku55", "medium", "deepseek32", undefined],
];
if (only === null || only === "switch") {
  for (const [a, aLevel, b, bLevel] of SWITCHES) {
    const step = `${a}@${aLevel ?? "default"} -> ${b}@${bLevel ?? "default"}`;
    const from = address.get(a);
    const to = address.get(b);
    if (from === undefined || to === undefined || (keyFilter !== null && !(keyFilter.includes(a) && keyFilter.includes(b)))) {
      continue;
    }
    const user1 = aiMessageFromText(AiRole.USER, ASK);
    const first = await turn("switch", `${step} (turn 1)`, from, [user1], aLevel);
    if (first === null) {
      continue;
    }
    const second = await turn("switch", step, to, [user1, first.message, aiMessageFromText(AiRole.USER, FOLLOW)], bLevel);
    if (second !== null) {
      record("switch", step, "ok", `turn1 ${summary(first.message)}; turn2 ${summary(second.message)}`);
    }
  }
}

// D. Claude's signed thinking is bound to the system prompt and tools it was written under (Pi's Bedrock notes): a second turn
// that changes either, with the first turn's thinking in the history.
if (only === null || only === "binding") {
  for (const [key, level] of [["haiku45", "high"], ["sonnet46", "high"], ["haiku55", "max"]] as const) {
    const to = address.get(key);
    if (to === undefined || (keyFilter !== null && !keyFilter.includes(key))) {
      continue;
    }
    const step = `${key}@${level} system and tools changed`;
    const user1 = aiMessageFromText(AiRole.USER, ASK);
    const first = await turn("binding", `${step} (turn 1)`, to, [user1], level, false, "You are terse.");
    if (first === null) {
      continue;
    }
    const second = await turn("binding", step, to, [user1, first.message, aiMessageFromText(AiRole.USER, FOLLOW)], level, true, "You answer in plain numerals only.");
    if (second !== null) {
      record("binding", step, "ok", `turn1 ${summary(first.message)}; turn2 ${summary(second.message)}`);
    }
  }
}

// Control: the reported bug, sent as it was before the adapters, straight to Bedrock with the unsigned block put back in.
if ((only === null || only === "control") && address.has("glm53") && address.has("haiku55")) {
  const first = await turn("control", "glm53 turn 1", address.get("glm53")!, [aiMessageFromText(AiRole.USER, ASK)], undefined);
  const block = first?.message.content.find((part) => part.kind === "reasoning" && part.text !== "");
  if (first !== null && block !== undefined && block.kind === "reasoning") {
    const sdk = bedrockRuntimeClient("eu-west-1", { profile: process.env["AWS_PROFILE"] ?? null });
    // the SDK lives in core's own node_modules
    const sdkModule = "../packages/core/node_modules/@aws-sdk/client-bedrock-runtime";
    const { ConverseCommand } = (await import(sdkModule)) as { ConverseCommand: new (input: unknown) => unknown };
    try {
      await guarded("control/haiku55 unfiltered", (sdk as unknown as { send(c: unknown): Promise<unknown> }).send(new ConverseCommand({
        modelId: "eu.anthropic.claude-haiku-5-5",
        messages: [
          { role: "user", content: [{ text: ASK }] },
          { role: "assistant", content: [{ reasoningContent: { reasoningText: { text: block.text } } }, { text: aiMessageText(first.message) || "391" }] },
          { role: "user", content: [{ text: FOLLOW }] },
        ],
        inferenceConfig: { maxTokens: MAX_OUTPUT },
        additionalModelRequestFields: { thinking: { type: "adaptive", display: "summarized" }, output_config: { effort: "medium" } },
      } as never)) as never);
      record("control", "unfiltered glm53 reasoning -> haiku55", "ok", "accepted (the bug did not reproduce)");
    } catch (error) {
      record("control", "unfiltered glm53 reasoning -> haiku55", "refused", error instanceof Error ? error.message.slice(0, 260) : String(error));
    }
  } else {
    record("control", "glm53 turn 1", "skipped", "GLM returned no reasoning block to replay");
  }
}

const counts = { ok: 0, refused: 0, skipped: 0 };
for (const cell of cells) {
  counts[cell.status] += 1;
}
console.log(`${seconds()}  done: ${counts.ok} ok, ${counts.refused} refused, ${counts.skipped} skipped`);
const out = flag("--json");
if (out !== null) {
  await Bun.write(out, JSON.stringify({ date: new Date().toISOString().slice(0, 10), cells }, null, 2));
}
process.exit(0);
