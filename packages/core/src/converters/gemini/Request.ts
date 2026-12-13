// ChatRequest -> the body of `generateContent` / `streamGenerateContent`. Pure: the same request, model, media and ids give the same
// body and the same report. The model is named in the URL, not in the body, so the body has no `model`.
import type { ChatRequest } from "@agent-harness/openrouter";

import { ChatPartType, ReasoningDetailType, fail, ok } from "../Converter";
import type { ConversionRefusal, ConversionReport, RequestContext, Result } from "../Converter";
import { applyPolicy } from "../Policy";
import { RefusedRequest, asRecord, clamp, dropOrRefuse, isHttpUrl, parseDataUri, refuse, stripSchemaKeywords, withoutNeutral } from "../WireHelpers";
import { geminiCapabilities } from "./Capabilities";
import { GeminiThinking, geminiProfile } from "./Models";
import type { GeminiProfile } from "./Models";
import { GEMINI_REASONING_FORMAT, GENERATED_CALL_PREFIX, SIGNATURE_ON_TEXT } from "./Response";
import type { GeminiPart } from "./Response";

export type GeminiContent = { role: "user" | "model"; parts: GeminiPart[] };
export type GeminiDeclaration = { name: string; description?: string; parametersJsonSchema?: unknown };
export type GeminiBody = {
  contents: GeminiContent[];
  systemInstruction?: { parts: { text: string }[] };
  tools?: { functionDeclarations: GeminiDeclaration[] }[];
  toolConfig?: { functionCallingConfig: { mode: string; allowedFunctionNames?: string[] } };
  generationConfig?: Record<string, unknown>;
  safetySettings?: unknown[];
  serviceTier?: string;
  cachedContent?: string;
};

type ChatMessage = ChatRequest["messages"][number];
type Part = Extract<ChatMessage, { role: "user" }>["content"] extends string | (infer P)[] ? P : never;
type Reasoning = NonNullable<ChatRequest["reasoning"]>;

/** What Gemini wants in `functionCall.thoughtSignature` when the history came from elsewhere. [U: Google's documented escape hatch] */
export const DUMMY_THOUGHT_SIGNATURE = "skip_thought_signature_validator";

const TOOL_NAME = /^[A-Za-z_][A-Za-z0-9_.:-]{0,63}$/;
const JSON_MIME = "application/json";
const GENERATED_PREFIX = GENERATED_CALL_PREFIX;

const IMAGE_MIME: Readonly<Record<string, string>> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", heic: "image/heic", heif: "image/heif" };
const VIDEO_MIME: Readonly<Record<string, string>> = { mp4: "video/mp4", mpeg: "video/mpeg", mov: "video/mov", avi: "video/avi", webm: "video/webm", wmv: "video/wmv", "3gpp": "video/3gpp", flv: "video/x-flv" };
const AUDIO_MIME: Readonly<Record<string, string>> = { wav: "audio/wav", mp3: "audio/mp3", aiff: "audio/aiff", aac: "audio/aac", ogg: "audio/ogg", flac: "audio/flac" };
const FILE_MIME: Readonly<Record<string, string>> = { pdf: "application/pdf", txt: "text/plain", md: "text/markdown", html: "text/html", csv: "text/csv", json: "application/json" };

/** A URL Gemini can read itself: a Cloud Storage object, a YouTube video, or a file already uploaded to its Files API. */
const NATIVE_URL = /^(gs:\/\/|https:\/\/(www\.)?(youtube\.com|youtu\.be)\/|https:\/\/generativelanguage\.googleapis\.com\/)/;

/** Keywords Gemini's response schema does not enforce; they are removed and reported so the caller validates the answer. */
const UNSUPPORTED_SCHEMA: ReadonlySet<string> = new Set(["minLength", "maxLength", "minProperties", "maxProperties", "uniqueItems", "contains"]);

/** The `thinkingBudget` an effort gets on a 2.5 model, before it is clamped to the model's range. */
const EFFORT_BUDGET: Readonly<Record<string, number>> = { minimal: 512, low: 1024, medium: 8192, high: 24576, xhigh: 32768, max: 32768 };

type CacheSource = { cache_control?: unknown; prompt_cache_breakpoint?: unknown };

function extension(name: string): string {
  const path = name.split(/[?#]/)[0] ?? name;
  return path.slice(path.lastIndexOf(".") + 1).toLowerCase();
}

type MediaKind = { field: string; table: Readonly<Record<string, string>>; kind: string };

/** An inline copy of media the transport resolved, a native URL, or a data URI; anything else is refused with what to do. */
function mediaPart(field: string, url: string, media: MediaKind, ctx: RequestContext, mimeHint?: string): GeminiPart {
  const data = parseDataUri(url);
  if (data !== null) {
    return { inlineData: { mimeType: data.mimeType, data: data.data } };
  }
  const resolved = ctx.media.get(url);
  if (resolved !== undefined) {
    return { inlineData: { mimeType: resolved.mediaType, data: resolved.base64 } };
  }
  if (NATIVE_URL.test(url)) {
    const mimeType = mimeHint ?? media.table[extension(url)];
    return mimeType === undefined ? { fileData: { fileUri: url } } : { fileData: { mimeType, fileUri: url } };
  }
  if (isHttpUrl(url)) {
    return refuse(field, `Gemini cannot fetch this ${media.kind} URL: resolve it to bytes first`);
  }
  return refuse(field, `a ${media.kind} is a data URI, a resolved URL, or a Cloud Storage, YouTube or Files API URL`);
}

function filePart(field: string, file: { file_data?: string; file_id?: string; filename?: string }, ctx: RequestContext): GeminiPart {
  const mimeHint = file.filename === undefined ? undefined : FILE_MIME[extension(file.filename)];
  if (file.file_id !== undefined) {
    return { fileData: { mimeType: mimeHint ?? "application/pdf", fileUri: file.file_id } };
  }
  return mediaPart(field, file.file_data ?? "", { field, table: FILE_MIME, kind: "file" }, ctx, mimeHint);
}

function partOf(field: string, part: Part, ctx: RequestContext, report: ConversionReport): GeminiPart | null {
  switch (part.type) {
    case ChatPartType.Text:
      return part.text.trim() === "" ? null : { text: part.text };
    case ChatPartType.Image:
      return mediaPart(field, part.image_url.url, { field, table: IMAGE_MIME, kind: "image" }, ctx);
    case ChatPartType.Audio: {
      const mimeType = AUDIO_MIME[part.input_audio.format.toLowerCase()];
      return mimeType === undefined ? refuse(field, `Gemini reads wav, mp3, aiff, aac, ogg and flac audio, not ${part.input_audio.format}`) : { inlineData: { mimeType, data: part.input_audio.data } };
    }
    case ChatPartType.Video:
    case "input_video": {
      const video = (part as { video_url: { url: string; processing?: string } }).video_url;
      if (video.processing !== undefined) {
        report.dropped.push({ field: `${field}.video_url.processing`, reason: "Gemini has no per-part video processing mode" });
      }
      return mediaPart(field, video.url, { field, table: VIDEO_MIME, kind: "video" }, ctx);
    }
    case ChatPartType.File:
      return filePart(field, part.file, ctx);
    default:
      return refuse(field, `Gemini cannot read a ${(part as { type: string }).type} content part`);
  }
}

function partsOf(field: string, content: string | readonly Part[] | null | undefined, ctx: RequestContext, report: ConversionReport): GeminiPart[] {
  if (content === undefined || content === null) {
    return [];
  }
  if (typeof content === "string") {
    return content.trim() === "" ? [] : [{ text: content }];
  }
  return content.flatMap((part, index) => {
    const converted = partOf(`${field}[${index}]`, part, ctx, report);
    return converted === null ? [] : [converted];
  });
}

function plainText(field: string, content: string | readonly { type: string; text?: string }[] | null | undefined): string {
  if (content === undefined || content === null) {
    return "";
  }
  if (typeof content === "string") {
    return content;
  }
  return content
    .map((part, index) => (part.type === ChatPartType.Text ? (part.text ?? "") : refuse(`${field}[${index}]`, "a tool result carries only text here")))
    .join("");
}

function push(contents: GeminiContent[], role: GeminiContent["role"], parts: GeminiPart[]): void {
  if (parts.length === 0) {
    return;
  }
  const last = contents[contents.length - 1];
  if (last !== undefined && last.role === role) {
    last.parts.push(...parts);
  } else {
    contents.push({ role, parts: [...parts] });
  }
}

function parseArguments(field: string, text: string): unknown {
  if (text.trim() === "") {
    return {};
  }
  try {
    const value: unknown = JSON.parse(text);
    return asRecord(value) ?? refuse(field, "the tool call arguments are not a JSON object");
  } catch {
    return refuse(field, "the tool call arguments are not valid JSON");
  }
}

type ReasoningDetail = NonNullable<Extract<ChatMessage, { role: "assistant" }>["reasoning_details"]>[number];

/** The thought signatures of an assistant turn by the id of the part they sit on; what is not Gemini's own is dropped and reported. */
function signaturesOf(field: string, details: readonly ReasoningDetail[] | undefined, report: ConversionReport): Map<string, string> {
  const found = new Map<string, string>();
  for (const detail of details ?? []) {
    if (detail.format !== GEMINI_REASONING_FORMAT) {
      report.dropped.push({ field, reason: `reasoning from ${detail.format ?? "an unknown origin"} is not Gemini's own` });
    } else if (detail.type === ReasoningDetailType.Encrypted && typeof detail.id === "string") {
      found.set(detail.id, detail.data);
    }
    // A thought summary is for the reader; Gemini needs only the signatures back.
  }
  return found;
}

function modelTurn(message: Extract<ChatMessage, { role: "assistant" }>, field: string, profile: GeminiProfile | null, ctx: RequestContext, report: ConversionReport): GeminiPart[] {
  const signatures = signaturesOf(`${field}.reasoning_details`, message.reasoning_details, report);
  const parts: GeminiPart[] = [];
  const text = typeof message.content === "string" ? message.content : (message.content ?? []).map((part) => (part.type === ChatPartType.Text ? part.text : "")).join("");
  if (text.trim() !== "") {
    const signature = signatures.get(SIGNATURE_ON_TEXT);
    parts.push({ text, ...(signature === undefined ? {} : { thoughtSignature: signature }) });
  }
  (message.tool_calls ?? []).forEach((call, at) => {
    const signature = signatures.get(call.id);
    // The id is echoed only when Gemini made it; one made up here would name a call the provider never saw.
    const echoed = call.id.startsWith(GENERATED_PREFIX) ? {} : { id: call.id };
    parts.push({
      functionCall: { name: call.function.name, args: parseArguments(`${field}.tool_calls[${at}].function.arguments`, call.function.arguments), ...echoed },
      ...(signature === undefined ? {} : { thoughtSignature: signature }),
    });
  });
  const firstCall = parts.find((part) => part.functionCall !== undefined);
  if (profile?.requiresSignature === true && firstCall !== undefined && !parts.some((part) => part.functionCall !== undefined && part.thoughtSignature !== undefined)) {
    firstCall.thoughtSignature = DUMMY_THOUGHT_SIGNATURE;
    report.adjusted.push({ field: `${field}.tool_calls`, from: "no thought signature", to: DUMMY_THOUGHT_SIGNATURE, reason: "this Gemini generation requires the signature of a replayed function call; the history did not come from Gemini" });
  }
  void ctx;
  return parts;
}

function toolNames(messages: ChatRequest["messages"]): Map<string, string> {
  const names = new Map<string, string>();
  for (const message of messages) {
    if (message.role === "assistant") {
      (message.tool_calls ?? []).forEach((call) => names.set(call.id, call.function.name));
    }
  }
  return names;
}

function convertMessages(req: ChatRequest, profile: GeminiProfile | null, ctx: RequestContext, report: ConversionReport): { system: string[]; contents: GeminiContent[] } {
  const system: string[] = [];
  const contents: GeminiContent[] = [];
  const names = toolNames(req.messages);
  let leading = true;
  req.messages.forEach((message, index) => {
    const field = `messages[${index}]`;
    if ((message.role === "system" || message.role === "developer") && leading) {
      const text = plainText(`${field}.content`, message.content);
      if (text.trim() !== "") {
        system.push(text);
      }
      return;
    }
    leading = false;
    switch (message.role) {
      case "system":
      case "developer":
        report.adjusted.push({ field, from: message.role, to: "user", reason: "a system message mid-conversation travels as user text" });
        push(contents, "user", partsOf(field, plainText(`${field}.content`, message.content), ctx, report));
        return;
      case "user":
        push(contents, "user", partsOf(`${field}.content`, message.content, ctx, report));
        return;
      case "assistant":
        push(contents, "model", modelTurn(message, field, profile, ctx, report));
        return;
      case "tool": {
        const name = names.get(message.tool_call_id);
        if (name === undefined) {
          refuse(`${field}.tool_call_id`, `answers a tool call (${message.tool_call_id}) that no assistant message made`);
        }
        const echoed = message.tool_call_id.startsWith(GENERATED_PREFIX) ? {} : { id: message.tool_call_id };
        push(contents, "user", [{ functionResponse: { name, response: { output: plainText(`${field}.content`, message.content) }, ...echoed } }]);
        return;
      }
    }
  });
  return { system, contents };
}

type FunctionTool = Extract<NonNullable<ChatRequest["tools"]>[number], { type: "function" }>;

function convertTools(req: ChatRequest, ctx: RequestContext, report: ConversionReport): GeminiDeclaration[] {
  const declarations: GeminiDeclaration[] = [];
  (req.tools ?? []).forEach((tool, index) => {
    const field = `tools[${index}]`;
    if (tool.type !== "function") {
      dropOrRefuse(report, ctx.policy.requireParameters, field, `${tool.type} is an OpenRouter server tool, not a Gemini one`);
      return;
    }
    const declared = tool as FunctionTool;
    const fn = declared.function;
    if (!TOOL_NAME.test(fn.name)) {
      refuse(`${field}.function.name`, "a Gemini function name starts with a letter or underscore and has at most 64 letters, digits, underscores, dots, colons or dashes");
    }
    if (fn.strict === true) {
      report.dropped.push({ field: `${field}.function.strict`, reason: "Gemini has no strict function schema" });
    }
    if (declared.cache_control !== undefined && declared.cache_control !== null) {
      report.dropped.push({ field: `${field}.cache_control`, reason: "Gemini caches through a cachedContent resource, not per tool" });
    }
    const parameters = fn.parameters === undefined ? undefined : stripSchemaKeywords(fn.parameters, new Set(["$schema"])).schema;
    declarations.push({ name: fn.name, ...(fn.description === undefined ? {} : { description: fn.description }), ...(parameters === undefined ? {} : { parametersJsonSchema: parameters }) });
  });
  return declarations;
}

function toolConfig(req: ChatRequest, hasTools: boolean, report: ConversionReport): GeminiBody["toolConfig"] {
  const choice = req.tool_choice;
  if (req.parallel_tool_calls === false && hasTools) {
    report.emulated.push({ field: "parallel_tool_calls", as: "only the first function call of an answer is kept" });
  }
  if (choice === undefined || choice === null || !hasTools) {
    return undefined;
  }
  if (choice === "auto") {
    return { functionCallingConfig: { mode: "AUTO" } };
  }
  if (choice === "none") {
    return { functionCallingConfig: { mode: "NONE" } };
  }
  if (choice === "required") {
    return { functionCallingConfig: { mode: "ANY" } };
  }
  const named = typeof choice === "object" && "function" in choice ? (choice as { function: { name: string } }).function.name : undefined;
  return named === undefined ? refuse("tool_choice", `cannot read ${JSON.stringify(choice)}`) : { functionCallingConfig: { mode: "ANY", allowedFunctionNames: [named] } };
}

type ResponseFormat = { mimeType?: string; schema?: unknown };

function responseFormat(req: ChatRequest, profile: GeminiProfile | null, hasTools: boolean, report: ConversionReport): ResponseFormat {
  const format = req.response_format;
  if (format === undefined || format === null || format.type === "text") {
    return {};
  }
  if (format.type === "json_object") {
    return { mimeType: JSON_MIME };
  }
  if (format.type !== "json_schema") {
    return refuse("response_format", `Gemini has no ${format.type} constrained output`);
  }
  if (hasTools && profile !== null && !profile.schemaWithTools) {
    refuse("response_format", "this Gemini generation cannot return a JSON schema and call functions in one request");
  }
  const { schema, stripped } = stripSchemaKeywords(format.json_schema.schema ?? { type: "object" }, UNSUPPORTED_SCHEMA);
  if (stripped.length > 0) {
    report.adjusted.push({ field: "response_format.json_schema.schema", from: stripped, to: "removed", reason: "Gemini's response schema does not enforce these keywords; validate the answer" });
  }
  if (format.json_schema.name !== "" || format.json_schema.description !== undefined) {
    report.dropped.push({ field: "response_format.json_schema.name", reason: "generateContent has no slot for the schema name or description" });
  }
  return { mimeType: JSON_MIME, schema };
}

function requestedEffort(req: ChatRequest): string | undefined {
  const effort = req.reasoning?.effort ?? req.reasoning_effort;
  return typeof effort === "string" ? effort : undefined;
}

function levelOf(profile: GeminiProfile, effort: string, report: ConversionReport): string {
  const adjust = (to: string): string => {
    report.adjusted.push({ field: "reasoning.effort", from: effort, to, reason: "this Gemini generation has no such thinking level" });
    return to;
  };
  switch (effort) {
    case "minimal":
      return profile.minimalLevel ? "MINIMAL" : adjust("LOW");
    case "low":
      return "LOW";
    case "medium":
      return "MEDIUM";
    case "high":
      return "HIGH";
    default:
      return profile.xhighLevel ? "XHIGH" : adjust("HIGH");
  }
}

/** `thinkingConfig`: a budget on 2.5, a level from 3, nothing before; thoughts are returned only when asked. */
function planThinking(req: ChatRequest, profile: GeminiProfile | null, report: ConversionReport): Record<string, unknown> | undefined {
  const reasoning: Reasoning | undefined = req.reasoning ?? undefined;
  const effort = requestedEffort(req);
  if (profile === null || profile.thinking === GeminiThinking.None || (reasoning === undefined && effort === undefined)) {
    return undefined; // the policy has already dropped or refused what the model does not list
  }
  const budget = reasoning?.max_tokens ?? undefined;
  const off = reasoning?.enabled === false || effort === "none";
  const config: Record<string, unknown> = { includeThoughts: !off && reasoning?.exclude !== true };
  if (profile.thinking === GeminiThinking.Level) {
    if (budget !== undefined) {
      refuse("reasoning.max_tokens", "this Gemini generation thinks by level, not by a token budget");
    }
    if (off) {
      config["thinkingLevel"] = levelOf(profile, "minimal", report);
    } else if (effort !== undefined) {
      config["thinkingLevel"] = levelOf(profile, effort, report);
    }
    return config;
  }
  const range = profile.budget;
  if (range === null) {
    return config;
  }
  if (off) {
    config["thinkingBudget"] = range.canDisable ? 0 : clamp(report, "reasoning.enabled", 0, range.min, range.max);
  } else if (budget !== undefined) {
    config["thinkingBudget"] = budget === -1 ? -1 : clamp(report, "reasoning.max_tokens", budget, range.min, range.max);
  } else if (effort !== undefined) {
    config["thinkingBudget"] = clamp(report, "reasoning.effort", EFFORT_BUDGET[effort] ?? EFFORT_BUDGET["medium"] ?? 8192, range.min, range.max);
  }
  return config;
}

function applyServiceTier(req: ChatRequest, body: GeminiBody, ctx: RequestContext, report: ConversionReport): void {
  const tier = req.service_tier ?? undefined;
  if (tier === undefined) {
    return;
  }
  if (tier === "default" || tier === "auto") {
    body.serviceTier = "standard";
  } else if (tier === "flex") {
    body.serviceTier = "flex";
  } else if (tier === "fast" || tier === "priority") {
    body.serviceTier = "priority";
  } else {
    dropOrRefuse(report, ctx.policy.requireParameters, "service_tier", `Gemini has no ${tier} tier`);
  }
}

function hasCacheControl(req: ChatRequest): boolean {
  if (req.cache_control !== undefined && req.cache_control !== null) {
    return true;
  }
  return req.messages.some((message) => Array.isArray(message.content) && message.content.some((part) => (part as CacheSource).cache_control !== undefined || (part as CacheSource).prompt_cache_breakpoint !== undefined));
}

function generationConfig(req: ChatRequest, profile: GeminiProfile | null, format: ResponseFormat, report: ConversionReport): Record<string, unknown> {
  const config: Record<string, unknown> = {};
  const maxOutput = req.max_completion_tokens ?? req.max_tokens ?? undefined;
  if (maxOutput !== undefined) {
    config["maxOutputTokens"] = maxOutput;
  }
  if (profile?.sampling === true) {
    if (req.temperature !== undefined && req.temperature !== null) {
      config["temperature"] = clamp(report, "temperature", req.temperature, 0, 2);
    }
    if (req.top_p !== undefined && req.top_p !== null) {
      config["topP"] = req.top_p;
    }
    if (req.top_k !== undefined && req.top_k !== null) {
      config["topK"] = req.top_k;
    }
  }
  if (profile?.penalties === true) {
    if (req.frequency_penalty !== undefined && req.frequency_penalty !== null && req.frequency_penalty !== 0) {
      config["frequencyPenalty"] = clamp(report, "frequency_penalty", req.frequency_penalty, -2, 1.99);
    }
    if (req.presence_penalty !== undefined && req.presence_penalty !== null && req.presence_penalty !== 0) {
      config["presencePenalty"] = clamp(report, "presence_penalty", req.presence_penalty, -2, 1.99);
    }
  }
  if (req.seed !== undefined && req.seed !== null) {
    config["seed"] = req.seed;
  }
  const stop = typeof req.stop === "string" ? [req.stop] : (req.stop ?? undefined);
  if (stop !== undefined && stop.length > 0) {
    config["stopSequences"] = stop; // the chat shape allows four, Gemini five
  }
  if (profile?.logprobs === true && req.logprobs === true) {
    config["responseLogprobs"] = true;
    if (req.top_logprobs !== undefined && req.top_logprobs !== null) {
      config["logprobs"] = clamp(report, "top_logprobs", req.top_logprobs, 1, 20);
    }
  }
  if (format.mimeType !== undefined) {
    config["responseMimeType"] = format.mimeType;
  }
  if (format.schema !== undefined) {
    config["responseJsonSchema"] = format.schema;
  }
  return config;
}

function build(req: ChatRequest, ctx: RequestContext, report: ConversionReport): GeminiBody {
  const profile = geminiProfile(ctx.model.id);
  if ((req.modalities ?? []).some((modality) => modality !== "text")) {
    refuse("modalities", "this converter asks Gemini for text only");
  }
  for (const field of ["prediction", "prompt_cache_key", "prompt_cache_options", "metadata", "session_id", "user"] as const) {
    const value = req[field];
    if (value !== undefined && value !== null && !(typeof value === "object" && Object.keys(value).length === 0) && value !== "") {
      dropOrRefuse(report, ctx.policy.requireParameters, field, "the Gemini Developer API has no slot for it; it stays in the run record");
    }
  }

  const { system, contents } = convertMessages(req, profile, ctx, report);
  if (contents.length === 0) {
    refuse("messages", "a Gemini request needs a user message");
  }
  const declarations = convertTools(req, ctx, report);
  const format = responseFormat(req, profile, declarations.length > 0, report);
  const body: GeminiBody = { contents };
  if (system.length > 0) {
    body.systemInstruction = { parts: system.map((text) => ({ text })) };
  }
  if (declarations.length > 0) {
    body.tools = [{ functionDeclarations: declarations }];
  }
  const config = toolConfig(req, declarations.length > 0, report);
  if (config !== undefined) {
    body.toolConfig = config;
  }
  const generation = generationConfig(req, profile, format, report);
  const thinking = planThinking(req, profile, report);
  if (thinking !== undefined) {
    generation["thinkingConfig"] = thinking;
  }
  if (Object.keys(generation).length > 0) {
    body.generationConfig = generation;
  }
  const safety = asRecord(asRecord(req.provider?.options)?.["google"])?.["safety_settings"];
  if (Array.isArray(safety)) {
    body.safetySettings = safety;
  }
  applyServiceTier(req, body, ctx, report);
  if (ctx.cachedContent !== undefined) {
    body.cachedContent = ctx.cachedContent;
  } else if (hasCacheControl(req)) {
    report.dropped.push({ field: "cache_control", reason: "Gemini caches through a cachedContent resource made beforehand, and none was given" });
  }
  return body;
}

/** The `generateContent` body for a chat request, and what was dropped, emulated or adjusted on the way. */
export function toGeminiRequest(req: ChatRequest, ctx: RequestContext): Result<{ body: GeminiBody; report: ConversionReport }, ConversionRefusal> {
  const policy = applyPolicy(withoutNeutral(req), geminiCapabilities(ctx.model), ctx.policy);
  if (!policy.ok) {
    return fail(policy.error);
  }
  const report = policy.value.report;
  try {
    return ok({ body: build(req, ctx, report), report });
  } catch (error) {
    if (error instanceof RefusedRequest) {
      return fail(error.refusal);
    }
    throw error;
  }
}
