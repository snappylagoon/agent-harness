// ChatRequest -> the body of `POST /v1/messages`. Pure: the same request, model and ids give the same body and the same report.
import type { ChatRequest } from "@agent-harness/openrouter";

import { AiReasoningEffort } from "../../generation/Settings";
import { BUDGETS, MIN_BUDGET, fittedBudget } from "../../bindings/bedrock/Claude";
import { fail, ok } from "../Converter";
import type { ConversionRefusal, ConversionReport, RequestContext, Result } from "../Converter";
import { applyPolicy } from "../Policy";
import { RefusedRequest, asRecord, clamp, dropOrRefuse, isHttpUrl, parseDataUri, refuse, withoutNeutral } from "../WireHelpers";
import { ClaudeGeneration, DEFAULT_MAX_TOKENS, anthropicProfile, exclusiveSampling } from "./Models";
import type { ClaudeProfile } from "./Models";
import { MAX_CACHE_BREAKPOINTS, anthropicCapabilities } from "./Capabilities";
import { ANTHROPIC_REASONING_FORMAT } from "./Response";

export const ANTHROPIC_VERSION = "2023-06-01";

/** A content block or any other object of the Messages body; validated against the generated `MessagesRequest` in tests. */
export type Block = Record<string, unknown>;
export type AnthropicTurn = { role: "user" | "assistant"; content: Block[] };
export type AnthropicBody = {
  model: string;
  max_tokens: number;
  messages: AnthropicTurn[];
  system?: string | Block[];
  stream?: boolean;
  stop_sequences?: string[];
  thinking?: Block;
  output_config?: { effort?: string; format?: Block };
  service_tier?: string;
  speed?: string;
  metadata?: { user_id: string };
  tool_choice?: Block;
  tools?: Block[];
  cache_control?: Block;
  temperature?: number;
  top_p?: number;
  top_k?: number;
};

type ChatMessage = ChatRequest["messages"][number];
type Reasoning = NonNullable<ChatRequest["reasoning"]>;

const IMAGE_TYPES: ReadonlySet<string> = new Set(["image/jpeg", "image/png", "image/gif", "image/webp"]);
const CACHE_TTLS: ReadonlySet<string> = new Set(["5m", "1h"]);
const TOOL_NAME = /^[a-zA-Z0-9_-]{1,128}$/;
const JSON_OBJECT_SUFFIX = "Reply with one valid JSON object and nothing else.";

/** Hints the policy does not classify: dropped and reported when set. */
const HINTS: readonly (keyof ChatRequest)[] = ["prediction", "prompt_cache_key", "prompt_cache_options"];

/** Anthropic tool ids are `[a-zA-Z0-9_-]+`; the same rewrite on the call and on its result keeps them paired. */
export function wireToolId(id: string): string {
  return id.replace(/[^a-zA-Z0-9_-]/g, "_");
}

type CacheSource = { cache_control?: { type?: string; ttl?: string } | null; prompt_cache_breakpoint?: { ttl?: string | null } | null };

function cacheControl(source: CacheSource): Block | undefined {
  const direct = source.cache_control;
  const marker = source.prompt_cache_breakpoint;
  if ((direct === undefined || direct === null) && (marker === undefined || marker === null)) {
    return undefined;
  }
  const ttl = direct?.ttl ?? marker?.ttl ?? undefined;
  return ttl !== undefined && CACHE_TTLS.has(ttl) ? { type: "ephemeral", ttl } : { type: "ephemeral" };
}

function textBlock(text: string, source: CacheSource = {}): Block | null {
  if (text.trim() === "") {
    return null; // Anthropic rejects a blank text block
  }
  const control = cacheControl(source);
  return control === undefined ? { type: "text", text } : { type: "text", text, cache_control: control };
}

function imageBlock(field: string, url: string): Block {
  const data = parseDataUri(url);
  if (data !== null) {
    if (!IMAGE_TYPES.has(data.mimeType)) {
      refuse(field, `Anthropic reads png, jpeg, gif and webp images, not ${data.mimeType}`);
    }
    return { type: "image", source: { type: "base64", media_type: data.mimeType, data: data.data } };
  }
  if (isHttpUrl(url)) {
    return { type: "image", source: { type: "url", url } };
  }
  return refuse(field, "an image is an https URL or a base64 data URI");
}

function fileBlock(field: string, file: { file_data?: string; file_id?: string; filename?: string }): Block {
  const title = file.filename === undefined ? {} : { title: file.filename };
  if (file.file_id !== undefined) {
    return { type: "document", source: { type: "file", file_id: file.file_id }, ...title };
  }
  const value = file.file_data ?? "";
  const data = parseDataUri(value);
  if (data !== null) {
    if (data.mimeType === "application/pdf") {
      return { type: "document", source: { type: "base64", media_type: data.mimeType, data: data.data }, ...title };
    }
    if (data.mimeType === "text/plain") {
      return { type: "document", source: { type: "text", media_type: data.mimeType, data: atob(data.data) }, ...title };
    }
    return refuse(field, `Anthropic reads PDF and plain text files, not ${data.mimeType}`);
  }
  if (isHttpUrl(value)) {
    return { type: "document", source: { type: "url", url: value }, ...title };
  }
  return refuse(field, "a file is a data URI, an https URL or a file_id");
}

type Part = Extract<ChatMessage, { role: "user" }>["content"] extends string | (infer P)[] ? P : never;

function partBlock(field: string, part: Part): Block | null {
  switch (part.type) {
    case "text":
      return textBlock(part.text, part);
    case "image_url":
      return imageBlock(field, part.image_url.url);
    case "file":
      return fileBlock(field, part.file);
    default:
      return refuse(field, `Anthropic cannot read a ${part.type} content part`);
  }
}

function contentBlocks(field: string, content: string | readonly Part[] | null | undefined): Block[] {
  if (content === undefined || content === null) {
    return [];
  }
  if (typeof content === "string") {
    const block = textBlock(content);
    return block === null ? [] : [block];
  }
  return content.flatMap((part, index) => {
    const block = partBlock(`${field}[${index}]`, part);
    return block === null ? [] : [block];
  });
}

type ReasoningDetail = NonNullable<Extract<ChatMessage, { role: "assistant" }>["reasoning_details"]>[number];
type OpenThinking = { index: number | undefined; thinking: string; signature: string };

/**
 * Thinking blocks go back unmodified, signature included, and only Claude's own. The entries of one block arrive in pieces
 * (text deltas, then the signature) sharing an `index`: they are joined here.
 */
function replayBlocks(field: string, details: readonly ReasoningDetail[] | undefined, report: ConversionReport): Block[] {
  if (details === undefined) {
    return [];
  }
  const blocks: Block[] = [];
  let open: OpenThinking | null = null;
  const flush = (): void => {
    if (open === null) {
      return;
    }
    if (open.signature === "") {
      report.dropped.push({ field, reason: "a thinking block without its signature cannot be replayed" });
    } else {
      blocks.push({ type: "thinking", thinking: open.thinking, signature: open.signature });
    }
    open = null;
  };
  for (const detail of details) {
    if (detail.format !== ANTHROPIC_REASONING_FORMAT) {
      flush();
      report.dropped.push({ field, reason: `reasoning from ${detail.format ?? "an unknown origin"} is not Claude's own` });
    } else if (detail.type === "reasoning.encrypted") {
      flush();
      blocks.push({ type: "redacted_thinking", data: detail.data });
    } else if (detail.type === "reasoning.text") {
      if (open === null || detail.index === undefined || open.index !== detail.index) {
        flush();
        open = { index: detail.index, thinking: "", signature: "" };
      }
      open.thinking += detail.text ?? "";
      open.signature = detail.signature ?? open.signature;
    } else {
      flush();
      report.dropped.push({ field, reason: `${detail.type} is not replayable to Anthropic` });
    }
  }
  flush();
  return blocks;
}

function parseArguments(field: string, text: string): unknown {
  if (text.trim() === "") {
    return {};
  }
  try {
    return JSON.parse(text);
  } catch {
    return refuse(field, "the tool call arguments are not valid JSON");
  }
}

function pushTurn(turns: AnthropicTurn[], role: AnthropicTurn["role"], blocks: Block[]): void {
  if (blocks.length === 0) {
    return;
  }
  const last = turns[turns.length - 1];
  if (last === undefined || last.role !== role) {
    turns.push({ role, content: [...blocks] });
    return;
  }
  for (const block of blocks) {
    if (block["type"] === "tool_result") {
      // Results come first in the user turn that answers the tool calls.
      const firstOther = last.content.findIndex((existing) => existing["type"] !== "tool_result");
      last.content.splice(firstOther === -1 ? last.content.length : firstOther, 0, block);
    } else {
      last.content.push(block);
    }
  }
}

function plainText(content: string | readonly { type: string; text?: string }[] | null | undefined): string {
  if (content === undefined || content === null) {
    return "";
  }
  return typeof content === "string" ? content : content.map((part) => part.text ?? "").join("");
}

function convertMessages(messages: ChatRequest["messages"], report: ConversionReport): { system: Block[]; turns: AnthropicTurn[] } {
  const system: Block[] = [];
  const turns: AnthropicTurn[] = [];
  let leading = true;
  messages.forEach((message, index) => {
    const field = `messages[${index}]`;
    if ((message.role === "system" || message.role === "developer") && leading) {
      const parts = typeof message.content === "string" ? [{ type: "text", text: message.content }] : message.content;
      for (const part of parts) {
        const block = textBlock(part.text, part as CacheSource);
        if (block !== null) {
          system.push(block);
        }
      }
      return;
    }
    leading = false;
    switch (message.role) {
      case "system":
      case "developer":
        // A system message after the conversation began has no slot: it becomes user text where it stands.
        report.adjusted.push({ field, from: message.role, to: "user", reason: "a system message mid-conversation travels as user text" });
        pushTurn(turns, "user", contentBlocks(field, plainText(message.content)));
        return;
      case "user":
        pushTurn(turns, "user", contentBlocks(`${field}.content`, message.content));
        return;
      case "assistant": {
        const blocks = [
          ...replayBlocks(`${field}.reasoning_details`, message.reasoning_details, report),
          ...contentBlocks(`${field}.content`, message.content),
          ...(message.tool_calls ?? []).map(
            (call, at): Block => ({
              type: "tool_use",
              id: wireToolId(call.id),
              name: call.function.name,
              input: parseArguments(`${field}.tool_calls[${at}].function.arguments`, call.function.arguments),
            }),
          ),
        ];
        pushTurn(turns, "assistant", blocks);
        return;
      }
      case "tool": {
        const inner = contentBlocks(`${field}.content`, message.content);
        const only = inner.length === 1 ? inner[0] : undefined;
        const content = only !== undefined && only["type"] === "text" && only["cache_control"] === undefined ? (only["text"] as string) : inner;
        pushTurn(turns, "user", [{ type: "tool_result", tool_use_id: wireToolId(message.tool_call_id), content }]);
        return;
      }
    }
  });
  return { system, turns };
}

type FunctionTool = Extract<NonNullable<ChatRequest["tools"]>[number], { type: "function" }>;

function convertTools(req: ChatRequest, ctx: RequestContext, report: ConversionReport): Block[] {
  const tools: Block[] = [];
  (req.tools ?? []).forEach((tool, index) => {
    const field = `tools[${index}]`;
    if (tool.type !== "function") {
      // Server tools run at OpenRouter; no other search engine is run in their place.
      dropOrRefuse(report, ctx.policy.requireParameters, field, `${tool.type} is an OpenRouter server tool, not a Claude one`);
      return;
    }
    const declared = tool as FunctionTool;
    const fn = declared.function;
    if (!TOOL_NAME.test(fn.name)) {
      refuse(`${field}.function.name`, "a Claude tool name is 1 to 128 letters, digits, underscores or hyphens");
    }
    const parameters = asRecord(fn.parameters) ?? {};
    if (parameters["type"] !== undefined && parameters["type"] !== "object") {
      refuse(`${field}.function.parameters`, "a Claude tool input schema is an object schema");
    }
    const control = cacheControl(declared);
    tools.push({
      name: fn.name,
      ...(fn.description === undefined ? {} : { description: fn.description }),
      input_schema: { type: "object", ...parameters },
      ...(typeof fn.strict === "boolean" ? { strict: fn.strict } : {}),
      ...(declared.defer_loading === true || fn.defer_loading === true ? { defer_loading: true } : {}),
      ...(control === undefined ? {} : { cache_control: control }),
    });
  });
  return tools;
}

function toolChoice(req: ChatRequest, tools: readonly Block[], thinking: boolean): Block | undefined {
  const choice = req.tool_choice;
  if (choice === undefined || choice === null) {
    return undefined;
  }
  const noParallel = req.parallel_tool_calls === false ? { disable_parallel_tool_use: true } : {};
  if (choice === "none") {
    return tools.length === 0 ? undefined : { type: "none" };
  }
  if (choice === "auto") {
    return tools.length === 0 ? undefined : { type: "auto", ...noParallel };
  }
  if (tools.length === 0) {
    return refuse("tool_choice", "a tool call is forced but no tool is declared");
  }
  if (thinking) {
    return refuse("tool_choice", "Claude cannot be forced to call a tool while it thinks; ask for auto or turn reasoning off");
  }
  if (choice === "required") {
    return { type: "any", ...noParallel };
  }
  const named = typeof choice === "object" && "function" in choice ? (choice as { function: { name: string } }).function.name : undefined;
  if (named === undefined || !tools.some((tool) => tool["name"] === named)) {
    return refuse("tool_choice", `names a tool that is not declared: ${named ?? JSON.stringify(choice)}`);
  }
  return { type: "tool", name: named, ...noParallel };
}

/** Claude's structured outputs take a subset of JSON schema: objects closed, no numeric or string bounds. [U: exact subset] */
const UNSUPPORTED_SCHEMA: ReadonlySet<string> = new Set([
  "minimum",
  "maximum",
  "exclusiveMinimum",
  "exclusiveMaximum",
  "multipleOf",
  "minLength",
  "maxLength",
  "maxItems",
  "uniqueItems",
  "minProperties",
  "maxProperties",
]);
const SCHEMA_MAPS: ReadonlySet<string> = new Set(["properties", "$defs", "definitions"]);

/** Walks a schema: objects are closed, unsupported keywords are collected and removed. A key under `properties` is a name, not a keyword. */
function rewriteSchema(node: unknown, found: Set<string>): unknown {
  if (Array.isArray(node)) {
    return node.map((item) => rewriteSchema(item, found));
  }
  const record = asRecord(node);
  if (record === null) {
    return node;
  }
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record)) {
    if (UNSUPPORTED_SCHEMA.has(key)) {
      found.add(key);
    } else if (SCHEMA_MAPS.has(key)) {
      out[key] = Object.fromEntries(Object.entries(asRecord(value) ?? {}).map(([name, child]) => [name, rewriteSchema(child, found)]));
    } else {
      out[key] = rewriteSchema(value, found);
    }
  }
  if (out["type"] === "object" && out["additionalProperties"] === undefined) {
    out["additionalProperties"] = false;
  }
  return out;
}

function responseFormat(req: ChatRequest, ctx: RequestContext, report: ConversionReport): { format?: Block; jsonObject: boolean } {
  const format = req.response_format;
  if (format === undefined || format === null || format.type === "text") {
    return { jsonObject: false };
  }
  if (format.type === "grammar" || format.type === "python") {
    return refuse("response_format", `Claude has no ${format.type} constrained output`);
  }
  if (format.type === "json_object") {
    report.emulated.push({ field: "response_format", as: "a system instruction to reply with one JSON object" });
    return { jsonObject: true };
  }
  const { name, description, schema, strict } = format.json_schema;
  const found = new Set<string>();
  const rewritten = rewriteSchema(schema ?? { type: "object" }, found);
  if (found.size > 0) {
    const names = [...found].sort();
    if (strict === true && ctx.policy.requireParameters) {
      refuse("response_format.json_schema.schema", `Claude cannot enforce ${names.join(", ")}`);
    }
    report.adjusted.push({
      field: "response_format.json_schema.schema",
      from: names,
      to: "removed",
      reason: "Claude's structured outputs do not enforce these keywords; validate the answer",
    });
  }
  if (name !== "" || description !== undefined) {
    report.dropped.push({ field: "response_format.json_schema.name", reason: "the Messages API has no slot for the schema name or description" });
  }
  return { format: { type: "json_schema", schema: rewritten }, jsonObject: false };
}

type ThinkingPlan = { thinking?: Block; effort?: string; on: boolean };

function plainEffort(report: ConversionReport, effort: string | null | undefined): AiReasoningEffort | undefined {
  if (effort === undefined || effort === null) {
    return undefined;
  }
  if (effort === "none") {
    return AiReasoningEffort.Off;
  }
  if (effort === AiReasoningEffort.Minimal) {
    report.adjusted.push({ field: "reasoning.effort", from: effort, to: AiReasoningEffort.Low, reason: "Claude has no minimal effort" });
    return AiReasoningEffort.Low;
  }
  const known = Object.values(AiReasoningEffort).find((value) => value === effort);
  return known ?? refuse("reasoning.effort", `${effort} is not an effort`);
}

function planThinking(req: ChatRequest, profile: ClaudeProfile | null, maxTokens: number, report: ConversionReport): ThinkingPlan {
  const reasoning: Reasoning = req.reasoning ?? {};
  const effort = plainEffort(report, reasoning.effort ?? req.reasoning_effort);
  const budget = reasoning.max_tokens ?? undefined;
  const off = reasoning.enabled === false || effort === AiReasoningEffort.Off;
  const asked = !off && (effort !== undefined || budget !== undefined || reasoning.enabled === true);
  if (profile === null) {
    if (asked) {
      refuse("reasoning", "cannot tell which Claude generation this model id is, so how it thinks is unknown");
    }
    return { on: false };
  }
  const thinksByDefault = profile.generation === ClaudeGeneration.Always;
  if (off) {
    if (thinksByDefault) {
      refuse("reasoning", "this Claude model always thinks and cannot turn it off; ask for a lower effort");
    }
    return profile.generation === ClaudeGeneration.Retired ? { on: false } : { thinking: { type: "disabled" }, on: false };
  }
  if (!asked) {
    return { on: thinksByDefault };
  }
  if (profile.generation === ClaudeGeneration.Retired) {
    refuse("reasoning", "this Claude generation cannot think");
  }
  const name = `Claude ${profile.version[0]}.${profile.version[1]}`;
  if (effort !== undefined && !profile.reasoningEfforts.has(effort)) {
    const allowed = [...profile.reasoningEfforts].filter((candidate) => candidate !== AiReasoningEffort.Off).join(", ");
    refuse("reasoning.effort", `${name} takes ${allowed}, not ${effort}`);
  }
  if (budget !== undefined && !profile.reasoningBudget) {
    refuse("reasoning.max_tokens", `${name} thinks by effort, not by a token budget`);
  }
  const omitted = reasoning.exclude === true;
  const budgetForm = profile.generation === ClaudeGeneration.Budget || (profile.generation === ClaudeGeneration.Hybrid && budget !== undefined);
  if (budgetForm) {
    const tokens = budget ?? BUDGETS[effort ?? AiReasoningEffort.Medium] ?? BUDGETS[AiReasoningEffort.High] ?? MIN_BUDGET;
    if (tokens < MIN_BUDGET) {
      refuse("reasoning.max_tokens", `a thinking budget is at least ${MIN_BUDGET} tokens`);
    }
    const fitted = fittedBudget(tokens, maxTokens);
    if (fitted !== tokens) {
      report.adjusted.push({ field: "reasoning.max_tokens", from: tokens, to: fitted, reason: `a thinking budget must leave room under max_tokens=${maxTokens}` });
    }
    if (fitted === null) {
      return { on: false };
    }
    return { thinking: { type: "enabled", budget_tokens: fitted, ...(omitted ? { display: "omitted" } : {}) }, on: true };
  }
  return {
    thinking: { type: "adaptive", display: omitted ? "omitted" : "summarized" },
    ...(effort === undefined ? {} : { effort }),
    on: true,
  };
}

/** Anthropic's cache holds at most four breakpoints (the top-level one counts); the last ones are kept. */
function capBreakpoints(body: AnthropicBody, report: ConversionReport): void {
  const holders: Block[] = [];
  body.tools?.forEach((tool) => holders.push(tool));
  if (Array.isArray(body.system)) {
    body.system.forEach((block) => holders.push(block));
  }
  body.messages.forEach((turn) => turn.content.forEach((block) => holders.push(block)));
  const marked = holders.filter((holder) => holder["cache_control"] !== undefined);
  const room = MAX_CACHE_BREAKPOINTS - (body.cache_control === undefined ? 0 : 1);
  for (const holder of marked.slice(0, Math.max(marked.length - room, 0))) {
    delete holder["cache_control"];
    report.dropped.push({ field: "cache_control", reason: `Claude takes ${MAX_CACHE_BREAKPOINTS} cache breakpoints; the earliest were not sent` });
  }
}

type Sampling = { temperature?: number; top_p?: number; top_k?: number };

/** Sampling: what this Claude generation takes, and the rules thinking adds. A knob that does not fit is dropped and reported. */
function sampling(req: ChatRequest, profile: ClaudeProfile | null, thinking: boolean, ctx: RequestContext, report: ConversionReport): Sampling {
  const requireParameters = ctx.policy.requireParameters;
  let temperature = req.temperature ?? undefined;
  let topP = req.top_p ?? undefined;
  let topK = req.top_k ?? undefined;
  if (profile === null || !profile.sampling) {
    return {}; // the policy has already dropped (or refused) every sampling knob the model does not list
  }
  if (temperature !== undefined && topP !== undefined && exclusiveSampling(profile)) {
    dropOrRefuse(report, requireParameters, "top_p", "Claude takes temperature or top_p, not both; temperature is kept");
    topP = undefined;
  }
  if (thinking && temperature !== undefined && temperature !== 1) {
    dropOrRefuse(report, requireParameters, "temperature", "Claude takes temperature 1 or none while it thinks");
    temperature = undefined;
  }
  if (thinking && topP !== undefined && topP < 0.95) {
    dropOrRefuse(report, requireParameters, "top_p", "Claude takes top_p of 0.95 or more, or none, while it thinks");
    topP = undefined;
  }
  if (thinking && topK !== undefined) {
    dropOrRefuse(report, requireParameters, "top_k", "Claude takes no top_k while it thinks");
    topK = undefined;
  }
  return {
    ...(temperature === undefined ? {} : { temperature: clamp(report, "temperature", temperature, 0, 1) }),
    ...(topP === undefined ? {} : { top_p: topP }),
    ...(topK === undefined ? {} : { top_k: topK }),
  };
}

function applyServiceTier(req: ChatRequest, body: AnthropicBody, ctx: RequestContext, report: ConversionReport): void {
  const tier = req.service_tier ?? undefined;
  if (tier === undefined) {
    return;
  }
  if (tier === "auto") {
    body.service_tier = "auto";
  } else if (tier === "default") {
    body.service_tier = "standard_only";
  } else if (tier === "fast" || tier === "priority") {
    body.speed = "fast";
  } else {
    dropOrRefuse(report, ctx.policy.requireParameters, "service_tier", `Claude has no ${tier} tier`);
  }
}

function build(req: ChatRequest, ctx: RequestContext, report: ConversionReport): AnthropicBody {
  const requireParameters = ctx.policy.requireParameters;
  const profile = anthropicProfile(ctx.model.id);
  if (req.logprobs === true) {
    refuse("logprobs", "Claude returns no log probabilities");
  }
  if ((req.modalities ?? []).some((modality) => modality !== "text")) {
    refuse("modalities", "Claude answers in text only");
  }
  for (const field of HINTS) {
    if (req[field] !== undefined && req[field] !== null) {
      dropOrRefuse(report, requireParameters, field, "Claude has no such parameter");
    }
  }
  for (const field of ["metadata", "session_id"] as const) {
    const value = req[field];
    if (value !== undefined && value !== null && !(typeof value === "object" && Object.keys(value).length === 0)) {
      dropOrRefuse(report, requireParameters, field, "the Messages API has no slot for it; it stays in the run record");
    }
  }

  const { system, turns } = convertMessages(req.messages, report);
  const maxTokens = req.max_completion_tokens ?? req.max_tokens ?? DEFAULT_MAX_TOKENS;
  const last = turns[turns.length - 1];
  if (last === undefined) {
    refuse("messages", "a Claude request needs a user message");
  }
  if (last.role === "assistant" && profile !== null && profile.generation !== ClaudeGeneration.Budget && profile.generation !== ClaudeGeneration.Retired) {
    refuse("messages", "this Claude generation takes no assistant prefill: the last message must be from the user");
  }

  const tools = convertTools(req, ctx, report);
  const plan = planThinking(req, profile, maxTokens, report);
  const format = responseFormat(req, ctx, report);
  const body: AnthropicBody = { model: ctx.model.id, max_tokens: maxTokens, messages: turns };

  const systemBlocks = [...system];
  if (format.jsonObject) {
    systemBlocks.push({ type: "text", text: JSON_OBJECT_SUFFIX });
  }
  if (systemBlocks.length > 0) {
    const cached = systemBlocks.some((block) => block["cache_control"] !== undefined);
    body.system = cached ? systemBlocks : systemBlocks.map((block) => block["text"] as string).join("\n\n");
  }
  if (tools.length > 0) {
    body.tools = tools;
  }
  const choice = toolChoice(req, tools, plan.on);
  if (choice !== undefined) {
    body.tool_choice = choice;
  }
  if (plan.thinking !== undefined) {
    body.thinking = plan.thinking;
  }
  if (plan.effort !== undefined || format.format !== undefined) {
    body.output_config = { ...(plan.effort === undefined ? {} : { effort: plan.effort }), ...(format.format === undefined ? {} : { format: format.format }) };
  }
  Object.assign(body, sampling(req, profile, plan.on, ctx, report));

  const stop = typeof req.stop === "string" ? [req.stop] : (req.stop ?? undefined);
  if (stop !== undefined && stop.length > 0) {
    body.stop_sequences = stop;
  }
  if (req.stream === true) {
    body.stream = true;
  }
  const top = req.cache_control === undefined || req.cache_control === null ? undefined : cacheControl(req);
  if (top !== undefined) {
    body.cache_control = top;
  }
  applyServiceTier(req, body, ctx, report);
  if (typeof req.user === "string" && req.user !== "") {
    const userId = req.user.slice(0, 512);
    if (userId !== req.user) {
      report.adjusted.push({ field: "user", from: req.user.length, to: 512, reason: "metadata.user_id is at most 512 characters" });
    }
    body.metadata = { user_id: userId };
  }

  capBreakpoints(body, report);
  return body;
}

/** The Messages body for a chat request, the headers it needs, and what was dropped, emulated or adjusted on the way. */
export function toAnthropicRequest(
  req: ChatRequest,
  ctx: RequestContext,
): Result<{ body: AnthropicBody; headers: Record<string, string>; report: ConversionReport }, ConversionRefusal> {
  const policy = applyPolicy(withoutNeutral(req), anthropicCapabilities(ctx.model), ctx.policy);
  if (!policy.ok) {
    return fail(policy.error);
  }
  const report = policy.value.report;
  try {
    const body = build(req, ctx, report);
    return ok({ body, headers: { "anthropic-version": ANTHROPIC_VERSION }, report });
  } catch (error) {
    if (error instanceof RefusedRequest) {
      return fail(error.refusal);
    }
    throw error;
  }
}
