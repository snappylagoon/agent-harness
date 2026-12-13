// ChatRequest -> the input of Bedrock `Converse` / `ConverseStream`. Pure: the same request and model give the same body.
//
// The bytes of a main chat request are a guarantee: a session in flight has a cached prefix (system, tools, history) and a body
// that changes by a byte starts it over. `tests/converters/bedrock` holds this map to the bodies the Converse request map built
// before the converter took its place.
import type { ChatRequest } from "@agent-harness/openrouter";

import type { AiCallError } from "../../Errors";
import { repr } from "../../Base";
import { AiErrorCode } from "../../ErrorCodes";
import { AiReasoningEffort } from "../../generation/Settings";
import type { AiResolvedTextSettings } from "../../generation/Settings";
import { AiFileMedium, mediaTypeFor, mediaTypeForPath } from "../../Media";
import type { MediaType } from "../../Media";
import { ReasoningReplay, replayable } from "../../reasoning/Adapter";
import { adapterFor } from "../../reasoning/Registry";
import { reasoningFromDetail } from "../Chat";
import { fail, ok } from "../Converter";
import type { ConversionRefusal, ConversionReport, RequestContext, Result } from "../Converter";
import { unsupportedOf } from "../Policy";
import { RefusedRequest, dropOrRefuse, parseDataUri, refuse } from "../WireHelpers";
import { bedrockCapabilities } from "./Capabilities";
import { FORMATS, base64Bytes, boundedSchema, wireToolId } from "./Wire";
import type { Wire } from "./Wire";

type ChatMessage = ChatRequest["messages"][number];
type Cache = { ttl?: string | null } | null | undefined;
type Part = { type: string; text?: string; cache_control?: Cache; [key: string]: unknown };
type Detail = NonNullable<Extract<ChatMessage, { role: "assistant" }>["reasoning_details"]>[number];
type ReasoningPart = NonNullable<ReturnType<typeof reasoningFromDetail>>;
type FunctionTool = { type: "function"; function: { name: string; description?: string; parameters?: unknown }; cache_control?: Cache };

/** The ceiling a thinking budget is fitted under when the request names none (Converse itself takes no `maxTokens`). */
const BUDGET_CEILING = 4096;
const BLOCK_KEY: Readonly<Record<string, string>> = { [AiFileMedium.Image]: "image", [AiFileMedium.Video]: "video" };
/**
 * Hints with no Converse field: dropped and reported, or refused under `require_parameters`. Which of them the model does not take
 * is the shared policy's answer (`unsupportedOf` over the capabilities); `prediction` is no OpenRouter `Parameter`, so it is read here.
 */
const HINTS = ["top_k", "min_p", "top_a", "frequency_penalty", "presence_penalty", "repetition_penalty", "logit_bias", "top_logprobs", "parallel_tool_calls"] as const;
const PREDICTION = "prediction";

export type BedrockBody = Wire & { modelId: string; messages: { role: "user" | "assistant"; content: Wire[] }[] };
export type BedrockRequestOptions = { readonly reasoningDisplay?: string };

function cachePointBlock(control: Cache): Wire {
  // `ttl` is sent only when the point carries one: for a model that takes only the 5-minute lifetime the field is omitted
  // ("including the field for these models can result in a ValidationException").
  const ttl = control?.ttl ?? undefined;
  return { cachePoint: ttl === undefined ? { type: "default" } : { type: "default", ttl } };
}

function textOf(content: string | readonly Part[] | null | undefined): string {
  if (content === undefined || content === null) {
    return "";
  }
  return typeof content === "string" ? content : content.filter((part) => part.type === "text").map((part) => part.text ?? "").join("\n");
}

function jsonName(name: string | undefined): string {
  return repr(name ?? "document");
}

/** A text file in a format Converse's document block lacks, sent as text under its name. */
function inlineText(name: string | undefined, format: string, data: Uint8Array, field: string): Wire {
  let content: string;
  try {
    content = new TextDecoder("utf-8", { fatal: true }).decode(data);
  } catch {
    return refuse(field, `${jsonName(name)} is not UTF-8 text, and Converse takes no ${format} files`, AiErrorCode.UnsupportedContent);
  }
  return { text: `<file name=${jsonName(name)} format=${repr(format)}>\n${content}\n</file>` };
}

/** A media or file part as a Converse block: bytes or an `s3://` location, never an http URL. */
function fileBlock(field: string, url: string, name?: string): Wire {
  const data = parseDataUri(url);
  let entry: MediaType;
  try {
    entry = data === null ? mediaTypeForPath(url) : mediaTypeFor(data.mimeType);
  } catch (error) {
    return refuse(field, error instanceof Error ? error.message : String(error), AiErrorCode.UnsupportedContent);
  }
  let source: Wire;
  let bytes: Uint8Array | undefined;
  if (data !== null) {
    bytes = base64Bytes(data.data);
    source = { bytes };
  } else if (url.startsWith("s3://")) {
    source = { s3Location: { uri: url } };
  } else {
    return refuse(field, "Converse takes file bytes or an s3:// location, nothing else", AiErrorCode.UnsupportedSource);
  }
  const formats = FORMATS[entry.medium];
  if (formats === undefined) {
    return refuse(field, `Converse takes no ${entry.medium} files`, AiErrorCode.UnsupportedContent);
  }
  if (!formats.has(entry.format)) {
    if (entry.medium === AiFileMedium.Text && bytes !== undefined) {
      return inlineText(name, entry.format, bytes, field);
    }
    return refuse(field, `Converse takes no ${entry.format} ${entry.medium} files`, AiErrorCode.UnsupportedContent);
  }
  const key = BLOCK_KEY[entry.medium];
  return key === undefined ? { document: { format: entry.format, name: name ?? "document", source } } : { [key]: { format: entry.format, source } };
}

/** The blocks of one content part; a blank text part makes none (Converse rejects it). */
function partBlock(field: string, part: Part): Wire | null {
  switch (part.type) {
    case "text":
      return (part.text ?? "").trim() === "" ? null : { text: part.text };
    case "image_url":
      return fileBlock(field, (part["image_url"] as { url: string }).url);
    case "video_url":
      return fileBlock(field, (part["video_url"] as { url: string }).url);
    case "file": {
      const file = part["file"] as { file_data?: string; file_id?: string; filename?: string };
      if (file.file_id !== undefined) {
        return refuse(field, "Converse takes no provider file ids: send the file's bytes", AiErrorCode.UnsupportedSource);
      }
      return fileBlock(field, file.file_data ?? "", file.filename);
    }
    default:
      return refuse(field, `Converse takes no ${part.type} content`, AiErrorCode.UnsupportedContent);
  }
}

function contentBlocks(field: string, content: string | readonly Part[] | null | undefined): Wire[] {
  if (content === undefined || content === null) {
    return [];
  }
  const parts: readonly Part[] = typeof content === "string" ? [{ type: "text", text: content }] : content;
  const blocks: Wire[] = [];
  parts.forEach((part, index) => {
    const block = partBlock(`${field}[${index}]`, part);
    if (block !== null) {
      blocks.push(block);
    }
    if (part.cache_control !== undefined && part.cache_control !== null) {
      blocks.push(cachePointBlock(part.cache_control));
    }
  });
  return blocks;
}

/**
 * What the reasoning adapter reads of the call, rebuilt from the request: the effort (`none` is `off`), the budget, the
 * sampling knobs and the cap. The same adapter that asked the legacy request for its thinking fields asks again.
 */
function adapterSettings(req: ChatRequest, modelId: string): AiResolvedTextSettings {
  const reasoning = req.reasoning ?? undefined;
  const effort = reasoning?.effort ?? req.reasoning_effort ?? undefined;
  let level: string | undefined;
  if (reasoning?.enabled === false || effort === "none") {
    level = AiReasoningEffort.Off;
  } else if (effort !== undefined && effort !== null) {
    level = effort;
  } else if (reasoning?.max_tokens !== undefined || reasoning?.enabled === true) {
    level = AiReasoningEffort.Medium;
  }
  const budget = reasoning?.max_tokens ?? undefined;
  return {
    kind: "text",
    modelId,
    maxOutputTokens: req.max_completion_tokens ?? req.max_tokens ?? BUDGET_CEILING,
    stopSequences: [],
    ...(req.temperature === undefined || req.temperature === null ? {} : { temperature: req.temperature }),
    ...(req.top_p === undefined || req.top_p === null ? {} : { topP: req.top_p }),
    ...(level === undefined ? {} : { reasoning: level }),
    ...(budget === undefined || level === AiReasoningEffort.Off ? {} : { reasoningBudgetTokens: budget }),
  } as AiResolvedTextSettings;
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

function pushTurn(turns: BedrockBody["messages"], role: "user" | "assistant", blocks: Wire[]): void {
  if (blocks.length === 0) {
    return;
  }
  const last = turns[turns.length - 1];
  if (last !== undefined && last.role === role) {
    // A tool turn and the user turn after it are one.
    last.content.push(...blocks);
  } else {
    turns.push({ role, content: [...blocks] });
  }
}

function reasoningBlock(part: ReasoningPart): Wire {
  if (part.redactedData !== null) {
    return { reasoningContent: { redactedContent: base64Bytes(part.redactedData) } };
  }
  const text: Wire = { text: part.text };
  if (part.signature !== null) {
    text["signature"] = part.signature;
  }
  return { reasoningContent: { reasoningText: text } };
}

function reasoningOf(message: ChatMessage): ReasoningPart[] {
  if (message.role !== "assistant") {
    return [];
  }
  return (message.reasoning_details ?? []).flatMap((detail: Detail) => reasoningFromDetail(detail) ?? []);
}

/** The assistant messages after the person's last message: the tool loop a model is still in. */
function turnInProgress(messages: ChatRequest["messages"]): readonly ChatMessage[] {
  let from = messages.length;
  while (from > 0 && messages[from - 1]?.role !== "user") {
    from -= 1;
  }
  return messages.slice(from).filter((message) => message.role === "assistant");
}

function convert(req: ChatRequest, ctx: RequestContext, options: BedrockRequestOptions, report: ConversionReport): BedrockBody {
  const modelId = ctx.model.id;
  const adapter = adapterFor({ modelId });
  const settings = adapterSettings(req, modelId);
  const requireParameters = ctx.policy.requireParameters;
  const declared = req.tools ?? [];
  if (declared.some((tool) => tool.type !== "function")) {
    refuse("tools", "Converse takes function tools only", AiErrorCode.UnsupportedSetting);
  }
  const tools = declared as FunctionTool[];

  if (req.temperature === 0) {
    refuse("temperature", "temperature=0.0 is rejected by some Bedrock models; use 0.1", AiErrorCode.UnsupportedValue);
  }
  if (req.response_format !== undefined && req.response_format !== null && req.response_format.type !== "text") {
    refuse("response_format", "Converse has no structured-output mode here: response_format", AiErrorCode.UnsupportedSetting);
  }
  if (req.seed !== undefined && req.seed !== null) {
    refuse("seed", "Converse takes no seed", AiErrorCode.UnsupportedSetting);
  }
  const choice = req.tool_choice ?? undefined;
  let toolChoice: Wire | undefined;
  if (choice === "required" || (typeof choice === "object" && choice !== null)) {
    if (tools.length === 0) {
      refuse("tool_choice", "a tool choice needs tools: declare the tool to be called", AiErrorCode.UnsupportedSetting);
    }
    if (adapter.thinks(settings)) {
      refuse("tool_choice", "Converse refuses a forced tool call while the model reasons: turn reasoning off", AiErrorCode.UnsupportedSetting);
    }
    if (choice === "required") {
      toolChoice = { any: {} };
    } else {
      const named = (choice as unknown as { function: { name: string } }).function.name;
      if (!tools.some((tool) => tool.function.name === named)) {
        refuse("tool_choice", `the tool ${JSON.stringify(named)} is not declared`, AiErrorCode.UnsupportedSetting);
      }
      toolChoice = { tool: { name: named } };
    }
  } else if (choice === "none") {
    dropOrRefuse(report, requireParameters, "tool_choice", "Converse cannot forbid a tool call; the model may still call one");
  }
  // Converse rejects toolUse and toolResult blocks without a toolConfig.
  if (tools.length === 0 && req.messages.some((m) => m.role === "tool" || (m.role === "assistant" && (m.tool_calls ?? []).length > 0))) {
    refuse("tools", "Converse replays tool calls only with toolConfig: declare the tools the history used", AiErrorCode.UnsupportedSetting);
  }
  const unsupported = new Set<string>(unsupportedOf(req, bedrockCapabilities(ctx.model)));
  for (const field of HINTS) {
    if (unsupported.has(field)) {
      dropOrRefuse(report, requireParameters, field, "Converse has no such parameter");
    }
  }
  if (req[PREDICTION] !== undefined && req[PREDICTION] !== null) {
    dropOrRefuse(report, requireParameters, PREDICTION, "Converse has no such parameter");
  }

  // Reasoning the model's family will not take is left out of the history. While a signing family thinks, a turn in progress
  // whose thinking cannot be sent cannot be made up either: the call is refused instead of failing on the provider's side.
  const kept = (message: ChatMessage): ReasoningPart[] => reasoningOf(message).filter((part) => replayable(adapter, part));
  if (adapter.replay === ReasoningReplay.OwnSigned && adapter.thinks(settings)) {
    const lost = turnInProgress(req.messages).some((message) => {
      const all = reasoningOf(message);
      return all.length > 0 && kept(message).length === 0;
    });
    if (lost) {
      refuse(
        "messages",
        "this turn's reasoning was written by another model and cannot be sent to this one while it is thinking: turn reasoning off for this model, or start a new turn",
        AiErrorCode.UnsupportedSetting,
      );
    }
  }

  const messages: BedrockBody["messages"] = [];
  const system: string[] = [];
  let systemPoint: Cache;
  let leading = true;
  req.messages.forEach((message, index) => {
    const field = `messages[${index}]`;
    if ((message.role === "system" || message.role === "developer") && leading) {
      const content = message.content as string | Part[];
      system.push(textOf(content));
      for (const part of typeof content === "string" ? [] : content) {
        if (part.cache_control !== undefined && part.cache_control !== null) {
          systemPoint = part.cache_control;
        }
      }
      return;
    }
    leading = false;
    switch (message.role) {
      case "system":
      case "developer":
        report.adjusted.push({ field, from: message.role, to: "user", reason: "a system message mid-conversation travels as user text" });
        pushTurn(messages, "user", contentBlocks(`${field}.content`, textOf(message.content as string | Part[])));
        return;
      case "user":
        pushTurn(messages, "user", contentBlocks(`${field}.content`, message.content as string | Part[]));
        return;
      case "assistant": {
        const blocks: Wire[] = kept(message).map(reasoningBlock);
        blocks.push(...contentBlocks(`${field}.content`, message.content as string | Part[] | null | undefined));
        (message.tool_calls ?? []).forEach((call, at) => {
          blocks.push({
            toolUse: {
              toolUseId: wireToolId(call.id),
              name: call.function.name,
              input: parseArguments(`${field}.tool_calls[${at}].function.arguments`, call.function.arguments),
            },
          });
        });
        pushTurn(messages, "assistant", blocks);
        return;
      }
      case "tool": {
        const parts: Part[] = typeof message.content === "string" ? [{ type: "text", text: message.content }] : (message.content as Part[]);
        const output = textOf(parts);
        const blocks: Wire[] = [
          {
            toolResult: {
              toolUseId: wireToolId(message.tool_call_id),
              content: [{ text: output.trim() ? output : "(no output)" }],
              status: (message as { is_error?: boolean }).is_error === true ? "error" : "success",
            },
          },
        ];
        // What else the result carried (files) follows it; a cache point on its text closes the turn's results.
        parts.forEach((part, at) => {
          if (part.type !== "text") {
            blocks.push(...contentBlocks(`${field}.content[${at}]`, [part]));
          }
        });
        const marked = parts.find((part) => part.type === "text" && part.cache_control !== undefined && part.cache_control !== null);
        if (marked !== undefined) {
          blocks.push(cachePointBlock(marked.cache_control));
        }
        pushTurn(messages, "user", blocks);
        return;
      }
    }
  });

  const body: Wire = { modelId, messages };
  const systemText = system.join("\n");
  if (systemText) {
    // A cache point after the system block: `[{text}, {cachePoint}]`.
    body["system"] = systemPoint === undefined ? [{ text: systemText }] : [{ text: systemText }, cachePointBlock(systemPoint)];
  }
  const inference: Wire = {};
  const maxTokens = req.max_completion_tokens ?? req.max_tokens ?? undefined;
  if (maxTokens !== undefined) {
    inference["maxTokens"] = maxTokens;
  }
  if (req.temperature !== undefined && req.temperature !== null) {
    inference["temperature"] = req.temperature;
  }
  if (req.top_p !== undefined && req.top_p !== null) {
    inference["topP"] = req.top_p;
  }
  const stop = typeof req.stop === "string" ? [req.stop] : (req.stop ?? undefined);
  if (stop !== undefined && stop.length > 0) {
    inference["stopSequences"] = [...stop];
  }
  body["inferenceConfig"] = inference;
  if (tools.length > 0) {
    const specs: Wire[] = [];
    for (const tool of tools) {
      specs.push({ toolSpec: { name: tool.function.name, description: tool.function.description, inputSchema: { json: boundedSchema(tool.function.parameters ?? { type: "object" }) } } });
      if (tool.cache_control !== undefined && tool.cache_control !== null) {
        // A cache point after the last tool closes the tool block: `tools: [..., {cachePoint}]`.
        specs.push(cachePointBlock(tool.cache_control));
      }
    }
    const toolConfig: Wire = { tools: specs };
    if (toolChoice !== undefined) {
      toolConfig["toolChoice"] = toolChoice;
    }
    body["toolConfig"] = toolConfig;
  }
  const fields = adapter.requestFields(settings, { display: options.reasoningDisplay ?? "summarized" });
  if ("retryable" in fields) {
    const failure = fields as AiCallError;
    refuse("reasoning", failure.message, failure.code);
  }
  if (Object.keys(fields).length > 0) {
    body["additionalModelRequestFields"] = fields;
  }
  return body as BedrockBody;
}

/** The Converse input for a chat request, and what was dropped, emulated or adjusted on the way (or the field that is refused). */
export function toBedrockRequest(
  req: ChatRequest,
  ctx: RequestContext,
  options: BedrockRequestOptions = {},
): Result<{ readonly body: BedrockBody; readonly report: ConversionReport }, ConversionRefusal> {
  const report: ConversionReport = { dropped: [], emulated: [], adjusted: [] };
  try {
    return ok({ body: convert(req, ctx, options, report), report });
  } catch (error) {
    if (error instanceof RefusedRequest) {
      return fail(error.refusal);
    }
    throw error;
  }
}
