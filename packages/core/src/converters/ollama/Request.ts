/**
 * `ChatRequest` to an Ollama `/api/chat` body. Pure: the window (`num_ctx`) comes from the converter's configuration,
 * media from the request context. The wire facts it encodes: images are base64 strings on the message; a tool message is
 * the tool's text alone, named by `tool_name`; thinking is a string with no signature; tool calls carry an object of
 * arguments; `think` is a boolean or a level string the model names; `format` is `"json"` or a JSON Schema.
 */

import { ChatPartType, ChatRole, ReasoningDetailType, emptyReport, fail, ok } from "../Converter";
import type { ChatRequest, ConversionRefusal, ConversionReport, RequestContext, Result } from "../Converter";
import { Param, applyPolicy } from "../Policy";
import { ollamaCapabilities } from "./Capabilities";
import type { OllamaFactsOf } from "./Capabilities";
import { OLLAMA_REASONING_FORMAT, ollamaRecord } from "./OllamaWire";
import type { OllamaWire } from "./OllamaWire";

type FunctionTool = { readonly type: string; readonly function: { readonly name: string; readonly description?: string; readonly parameters?: unknown } };
type Part = { readonly type: string; readonly [key: string]: unknown };

const EFFORT_NONE = "none";
const EFFORT_HIGH = "high";
const FORMAT_JSON = "json";
const FORMAT_JSON_OBJECT = "json_object";
const FORMAT_JSON_SCHEMA = "json_schema";
const TOOL_CHOICE_NONE = "none";
const FUNCTION_TOOL = "function";
const DATA_URI = /^data:([^;,]*)((?:;[^;,]*)*),(.*)$/s;

/**
 * The request fields no Ollama endpoint has an equivalent for. They are hints: dropped and reported, or refused when
 * `provider.require_parameters` is true.
 */
const UNMAPPED_FIELDS: readonly string[] = [
  "service_tier",
  "user",
  "metadata",
  "session_id",
  "cache_control",
  "prompt_cache_key",
  "prompt_cache_options",
  Param.TopA,
];

export type OllamaRequestOptions = {
  /** The window asked of Ollama on every call: it runs a model at 4096 when told nothing. */
  readonly contextTokens?: number;
  readonly factsOf?: OllamaFactsOf;
};

export type OllamaChatBody = OllamaWire;

function refusal(field: string, message: string): ConversionRefusal {
  return { field, message };
}

function partsOf(content: unknown): Part[] {
  if (typeof content === "string") {
    return [{ type: ChatPartType.Text, text: content }];
  }
  return Array.isArray(content) ? (content as Part[]) : [];
}

function decodeBase64(data: string): string {
  return new TextDecoder("utf-8").decode(Buffer.from(data, "base64"));
}

function dataUri(url: string): { readonly mediaType: string; readonly base64: boolean; readonly data: string } | null {
  const match = DATA_URI.exec(url);
  if (match === null) {
    return null;
  }
  return { mediaType: match[1] ?? "", base64: (match[2] ?? "").includes("base64"), data: match[3] ?? "" };
}

function imageOf(url: string, field: string, ctx: RequestContext): Result<string, ConversionRefusal> {
  const inline = dataUri(url);
  if (inline !== null) {
    return inline.base64 ? ok(inline.data) : fail(refusal(field, "an image data URI must be base64"));
  }
  const resolved = ctx.media.get(url);
  return resolved === undefined ? fail(refusal(field, "Ollama takes images as bytes; it fetches no URL")) : ok(resolved.base64);
}

/** One message's content as the text Ollama reads and the images it carries. */
function readParts(
  parts: readonly Part[],
  field: string,
  ctx: RequestContext,
): Result<{ readonly texts: string[]; readonly images: string[] }, ConversionRefusal> {
  const texts: string[] = [];
  const images: string[] = [];
  for (const [i, part] of parts.entries()) {
    const where = `${field}.content[${i}]`;
    if (part.type === ChatPartType.Text) {
      texts.push(String(part["text"] ?? ""));
    } else if (part.type === ChatPartType.Image) {
      const image = imageOf(String(ollamaRecord(part["image_url"])["url"] ?? ""), where, ctx);
      if (!image.ok) {
        return image;
      }
      images.push(image.value);
    } else if (part.type === ChatPartType.File) {
      const file = ollamaRecord(part["file"]);
      const inline = dataUri(String(file["file_data"] ?? ""));
      if (inline === null || !inline.base64 || !inline.mediaType.startsWith("text/")) {
        return fail(refusal(where, `Ollama takes text files only, not ${inline?.mediaType || "a file reference"}`));
      }
      texts.push(`[${String(file["filename"] ?? "file")}]\n${decodeBase64(inline.data)}`);
    } else {
      return fail(refusal(where, `Ollama takes no ${part.type} part`));
    }
  }
  return ok({ texts, images });
}

/** The thinking an assistant message carries that Ollama may be sent: its own, and what no family signed. */
function thinkingOf(message: OllamaWire): string {
  const details = Array.isArray(message["reasoning_details"]) ? (message["reasoning_details"] as OllamaWire[]) : [];
  if (details.length === 0) {
    return typeof message["reasoning"] === "string" ? message["reasoning"] : "";
  }
  return details
    .filter((detail) => detail["type"] === ReasoningDetailType.Text && (detail["format"] == null || detail["format"] === OLLAMA_REASONING_FORMAT))
    .map((detail) => String(detail["text"] ?? ""))
    .join("");
}

function toolCallsOf(message: OllamaWire, names: Map<string, string>, field: string): Result<OllamaWire[], ConversionRefusal> {
  const calls: OllamaWire[] = [];
  for (const [i, raw] of (Array.isArray(message["tool_calls"]) ? (message["tool_calls"] as OllamaWire[]) : []).entries()) {
    const fn = ollamaRecord(raw["function"]);
    const text = fn["arguments"];
    let args: unknown = {};
    if (typeof text === "string" && text.trim() !== "") {
      try {
        args = JSON.parse(text);
      } catch {
        return fail(refusal(`${field}.tool_calls[${i}]`, "the arguments are not JSON"));
      }
    }
    if (typeof args !== "object" || args === null || Array.isArray(args)) {
      return fail(refusal(`${field}.tool_calls[${i}]`, "the arguments are not an object"));
    }
    const id = String(raw["id"] ?? "");
    names.set(id, String(fn["name"]));
    calls.push({ id, function: { name: String(fn["name"]), arguments: args } });
  }
  return ok(calls);
}

function messagesOf(req: ChatRequest, ctx: RequestContext): Result<OllamaWire[], ConversionRefusal> {
  const out: OllamaWire[] = [];
  const names = new Map<string, string>();
  for (const [i, raw] of req.messages.entries()) {
    const message = raw as unknown as OllamaWire;
    const field = `messages[${i}]`;
    const read = readParts(partsOf(message["content"]), field, ctx);
    if (!read.ok) {
      return read;
    }
    const text = read.value.texts.join("\n\n");
    switch (message["role"]) {
      case ChatRole.System:
      case ChatRole.Developer:
        out.push({ role: ChatRole.System, content: text });
        break;
      case ChatRole.Tool:
        // An Ollama tool message is the tool's text alone; what else the tool returned, such as a screenshot, follows as
        // a user message, where images are read.
        out.push({ role: ChatRole.Tool, content: text, tool_name: names.get(String(message["tool_call_id"])) ?? "" });
        if (read.value.images.length > 0) {
          out.push({ role: ChatRole.User, content: "", images: read.value.images });
        }
        break;
      case ChatRole.Assistant: {
        const mapped: OllamaWire = { role: ChatRole.Assistant, content: text };
        const thinking = thinkingOf(message);
        if (thinking) {
          mapped["thinking"] = thinking;
        }
        const calls = toolCallsOf(message, names, field);
        if (!calls.ok) {
          return calls;
        }
        if (calls.value.length > 0) {
          mapped["tool_calls"] = calls.value;
        }
        out.push(mapped);
        break;
      }
      default: {
        const mapped: OllamaWire = { role: ChatRole.User, content: text };
        if (read.value.images.length > 0) {
          mapped["images"] = read.value.images;
        }
        out.push(mapped);
      }
    }
  }
  return ok(out);
}

function stopOf(stop: ChatRequest["stop"]): string[] | undefined {
  if (stop === undefined || stop === null) {
    return undefined;
  }
  const list = typeof stop === "string" ? [stop] : [...stop];
  return list.length === 0 ? undefined : list;
}

function optionsOf(req: ChatRequest, contextTokens: number | undefined): OllamaWire {
  const options: OllamaWire = {};
  const set = (key: string, value: unknown): void => {
    if (value !== undefined && value !== null) {
      options[key] = value;
    }
  };
  set("num_predict", req.max_completion_tokens ?? req.max_tokens);
  set("temperature", req.temperature);
  set("top_p", req.top_p);
  set("top_k", req.top_k);
  set("min_p", req.min_p);
  set("seed", req.seed);
  set("stop", stopOf(req.stop));
  set("repeat_penalty", req.repetition_penalty);
  set("frequency_penalty", req.frequency_penalty);
  set("presence_penalty", req.presence_penalty);
  set("num_ctx", contextTokens);
  return options;
}

/** `think`: a boolean, or the level string a model that names levels takes. `undefined` when the request does not say. */
function thinkOf(req: ChatRequest, levels: readonly string[] | undefined, thinks: boolean, report: ConversionReport): boolean | string | undefined {
  if (!thinks) {
    return undefined;
  }
  const effort = req.reasoning?.effort ?? req.reasoning_effort ?? undefined;
  if (effort === EFFORT_NONE || req.reasoning?.enabled === false) {
    // a model that always thinks has no off switch to send
    return levels === undefined ? false : undefined;
  }
  if (req.reasoning?.enabled !== true && effort === undefined) {
    return undefined;
  }
  if (req.reasoning?.max_tokens !== undefined && req.reasoning.max_tokens !== null) {
    report.dropped.push({ field: "reasoning.max_tokens", reason: "Ollama has no thinking budget" });
  }
  if (levels !== undefined) {
    return effort !== undefined && levels.includes(effort) ? effort : true;
  }
  if (effort !== undefined && effort !== EFFORT_HIGH) {
    report.adjusted.push({ field: "reasoning.effort", from: effort, to: true, reason: "think is a boolean for this model" });
  }
  return true;
}

function formatOf(req: ChatRequest): unknown {
  const format = req.response_format as { type?: string; json_schema?: { schema?: unknown } } | undefined | null;
  if (format?.type === FORMAT_JSON_OBJECT) {
    return FORMAT_JSON;
  }
  if (format?.type === FORMAT_JSON_SCHEMA) {
    return format.json_schema?.schema ?? FORMAT_JSON;
  }
  return undefined;
}

export function toOllamaChatRequest(
  req: ChatRequest,
  ctx: RequestContext,
  options: OllamaRequestOptions = {},
): Result<{ readonly body: OllamaChatBody; readonly report: ConversionReport }, ConversionRefusal> {
  const caps = ollamaCapabilities(ctx.model, options.factsOf);
  const tools = (req.tools ?? []).filter((tool): tool is FunctionTool & typeof tool => tool.type === FUNCTION_TOOL);
  if ((req.tools ?? []).length > tools.length) {
    return fail(refusal(Param.Tools, "Ollama calls function tools only"));
  }
  if (tools.length > 0 && !caps.supportedParameters.has(Param.Tools)) {
    return fail(refusal(Param.Tools, "this model declares no tool support"));
  }
  const decided = applyPolicy(req, caps, ctx.policy);
  if (!decided.ok) {
    return decided;
  }
  const report = emptyReport();
  report.dropped.push(...decided.value.report.dropped);
  report.emulated.push(...decided.value.report.emulated);
  for (const field of UNMAPPED_FIELDS) {
    const value = (req as Record<string, unknown>)[field];
    if (value === undefined || value === null) {
      continue;
    }
    if (ctx.policy.requireParameters) {
      return fail(refusal(field, "unsupported and provider.require_parameters is true"));
    }
    if (!report.dropped.some((entry) => entry.field === field)) {
      report.dropped.push({ field, reason: "Ollama has no equivalent" });
    }
  }
  const messages = messagesOf(req, ctx);
  if (!messages.ok) {
    return messages;
  }
  const efforts = caps.detail.reasoning?.efforts;
  const body: OllamaChatBody = { model: ctx.model.id, messages: messages.value, stream: req.stream === true };
  const sampling = optionsOf(req, options.contextTokens);
  if (Object.keys(sampling).length > 0) {
    body["options"] = sampling;
  }
  // `none` is sending no tools.
  if (tools.length > 0 && req.tool_choice !== TOOL_CHOICE_NONE) {
    body["tools"] = tools.map((tool) => ({
      type: FUNCTION_TOOL,
      function: { name: tool.function.name, description: tool.function.description, parameters: tool.function.parameters },
    }));
  }
  const format = formatOf(req);
  if (format !== undefined) {
    body["format"] = format;
  }
  const think = thinkOf(req, efforts === undefined ? undefined : [...efforts], caps.supportedParameters.has(Param.Reasoning), report);
  if (think !== undefined) {
    body["think"] = think;
  }
  return ok({ body, report });
}
