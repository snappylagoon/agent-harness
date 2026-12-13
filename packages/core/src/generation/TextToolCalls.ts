/**
 * Tool calls a model wrote as text: one registry of per-family parsers, and `repairTextToolCalls`, which a binding applies to
 * each finished generation.
 *
 * A model that was trained to call tools in its own text syntax can still emit that syntax in a text block, even when the
 * request declared the tools properly. DeepSeek V3.2 writes its calls as DSML (`<｜DSML｜function_calls>` ...). On Bedrock the
 * service parses the calls into Converse `toolUse` blocks itself, but it leaves the opening marker behind in the text (seen
 * live, 2026-12-03: every tool turn of the Bedrock DeepSeek V3.2 offering carried `<｜DSML｜function_calls` as text beside real `toolUse` blocks),
 * and a call it fails to parse would stay whole in the text. Neither was handled here, so the first showed as garbage in the
 * answer and the second would end the turn with no call made.
 *
 * What `repairTextToolCalls` does, for a family with a parser (`textToolCallParserFor`):
 * - markup beside real tool calls is a leaked marker: it is cut from the text; the calls the model made stand;
 * - markup with no real tool call is parsed into `tool_use` parts (the stop reason becomes `tool_use`), but only calls that
 *   name a declared tool and whose arguments fit its schema (known names, required fields, types); the model's own text is kept;
 * - markup that cannot be parsed, or a call that does not fit, is an error (`tool_call_as_text`), never a step, and nothing
 *   is executed.
 * Text with no markup is returned untouched, and a model without a parser is never looked at.
 *
 * A family is one more entry in `TEXT_TOOL_CALL_PARSERS` (DeepSeek's older `<｜tool▁calls▁begin｜>` form would be the next).
 */

import { AiCallErrorKind } from "../Errors";
import type { AiCallError } from "../Errors";
import { AiErrorCode } from "../ErrorCodes";
import { newId } from "../Ids";
import { AiMessageSchema, aiMessageToolUses } from "../Messages";
import type { AiContent } from "../Messages";
import type { ChatRequest } from "../converters/Converter";
import { AiTurnSchema, AiStopReason, aiCallError, isAiCallError, isAiTurn } from "./Result";
import type { AiTurn } from "./Result";
import type { AiStreamEvent } from "./Streaming";

/** One call found in text: the tool's name and its arguments as the model wrote them (values still text). */
export type TextToolCall = {
  readonly name: string;
  readonly args: readonly { readonly name: string; readonly value: string; readonly isString: boolean }[];
};

/** What a parser found in one text block. `problem` is set when markup is there that could not be read as calls. */
export type ParsedToolText = {
  /** The text with every recognised block, and every leaked marker, cut out. */
  readonly text: string;
  readonly calls: readonly TextToolCall[];
  readonly problem: string | null;
  /** Whether the text held any of the family's markup at all. */
  readonly found: boolean;
};

export type TextToolCallParser = {
  readonly family: string;
  /** Whether it reads the text of this model (the model id of the address). */
  readonly appliesTo: (modelId: string) => boolean;
  readonly parse: (text: string) => ParsedToolText;
};

// ── DSML (DeepSeek V3.2) ────────────────────────────────────────────────────────────────────────────────────────────

const BAR = "｜";
const DSML = `${BAR}DSML${BAR}`;
const ANY_DSML = new RegExp(`<\\/?${DSML}`);
const BLOCK = new RegExp(`<${DSML}function_calls>([\\s\\S]*?)<\\/${DSML}function_calls>`, "g");
const INVOKE = new RegExp(`<${DSML}invoke\\s+name="([^"]+)"\\s*>([\\s\\S]*?)<\\/${DSML}invoke>`, "g");
const PARAMETER = new RegExp(`<${DSML}parameter\\s+name="([^"]+)"(?:\\s+string="(true|false)")?\\s*>([\\s\\S]*?)<\\/${DSML}parameter>`, "g");
// whatever DSML is left once the complete blocks are gone: an opener alone (`<｜DSML｜function_calls`, with or without `>`) or a stray tag
const LEFTOVER = new RegExp(`<\\/?${DSML}[a-z_]*(?:\\s[^>\\n]*)?>?`, "g");

function parseDsml(text: string): ParsedToolText {
  if (!ANY_DSML.test(text)) {
    return { text, calls: [], problem: null, found: false };
  }
  const calls: TextToolCall[] = [];
  let problem: string | null = null;
  let rest = text.replace(BLOCK, (_whole, body: string) => {
    const invokes = [...body.matchAll(INVOKE)];
    // a block whose body is not made of invokes alone is not understood: never guess
    if (invokes.length === 0 || body.replace(INVOKE, "").trim() !== "") {
      problem = "a function_calls block that holds something other than complete invoke elements";
      return "";
    }
    for (const invoke of invokes) {
      const given = [...invoke[2]!.matchAll(PARAMETER)];
      if (invoke[2]!.replace(PARAMETER, "").trim() !== "") {
        problem = `the call to ${invoke[1]} has something other than complete parameter elements`;
      }
      calls.push({
        name: invoke[1]!,
        args: given.map((arg) => ({ name: arg[1]!, value: arg[3]!, isString: arg[2] !== "false" })),
      });
    }
    return "";
  });
  rest = rest.replace(LEFTOVER, "");
  return { text: rest.replace(/[ \t]+$/gm, "").trimEnd(), calls, problem, found: true };
}

/** The parsers, one per model family; the first that applies to the model reads its text. */
export const TEXT_TOOL_CALL_PARSERS: TextToolCallParser[] = [
  { family: "deepseek-dsml", appliesTo: (modelId) => /deepseek/i.test(modelId), parse: parseDsml },
];

export function textToolCallParserFor(modelId: string): TextToolCallParser | null {
  return TEXT_TOOL_CALL_PARSERS.find((parser) => parser.appliesTo(modelId)) ?? null;
}

// ── fitting a call to its tool ──────────────────────────────────────────────────────────────────────────────────────

type Schema = { readonly type?: unknown; readonly properties?: Record<string, Schema>; readonly required?: unknown };

/** The argument as the schema's type wants it: a value the model wrote as JSON when it is not a string. */
function typed(value: string, isString: boolean, schema: Schema | undefined): { ok: true; value: unknown } | { ok: false; why: string } {
  const type = schema?.type;
  if (type === "string" || (isString && type === undefined)) {
    return { ok: true, value };
  }
  try {
    const parsed: unknown = JSON.parse(value);
    const got = Array.isArray(parsed) ? "array" : parsed === null ? "null" : typeof parsed;
    const fits =
      type === undefined || type === got || (type === "integer" && Number.isInteger(parsed));
    return fits ? { ok: true, value: parsed } : { ok: false, why: `expected ${String(type)}, got ${got}` };
  } catch {
    return { ok: false, why: `expected ${String(type)}, got text that is not JSON` };
  }
}

/** A `tool_use` for the call, or why it does not fit the declared tool. */
type DeclaredTool = { readonly name: string; readonly inputSchema: unknown };

/** The function tools a request declares. */
function declaredTools(request: ChatRequest): readonly DeclaredTool[] {
  const tools: DeclaredTool[] = [];
  for (const tool of request.tools ?? []) {
    const fn = (tool as { function?: { name: string; parameters?: unknown } }).function;
    if (fn !== undefined) {
      tools.push({ name: fn.name, inputSchema: fn.parameters ?? {} });
    }
  }
  return tools;
}

function fitted(call: TextToolCall, tools: readonly DeclaredTool[]): AiContent | string {
  const declared = tools.find((tool) => tool.name === call.name);
  if (declared === undefined) {
    return `the model called ${call.name}, which is not a declared tool`;
  }
  const schema = declared.inputSchema as Schema;
  const input: Record<string, unknown> = {};
  for (const arg of call.args) {
    const property = schema.properties?.[arg.name];
    if (schema.properties !== undefined && property === undefined) {
      return `${call.name} takes no argument ${arg.name}`;
    }
    const value = typed(arg.value, arg.isString, property);
    if (!value.ok) {
      return `${call.name}: ${arg.name}: ${value.why}`;
    }
    input[arg.name] = value.value;
  }
  const required = Array.isArray(schema.required) ? (schema.required as string[]) : [];
  const missing = required.filter((name) => !(name in input));
  if (missing.length > 0) {
    return `${call.name} is missing ${missing.join(", ")}`;
  }
  return { kind: "tool_use", toolUseId: `text_${newId().slice(0, 12)}`, name: call.name, input } as AiContent;
}

// ── applying it ─────────────────────────────────────────────────────────────────────────────────────────────────────

/** The error that says the model wrote a call as text and it could not be used. Visible, never a step. */
export function toolCallAsText(why: string): AiCallError {
  return aiCallError({
    kind: AiCallErrorKind.Transport,
    code: AiErrorCode.ToolCallAsText,
    message: `The model wrote a tool call as text and it could not be parsed (${why}); nothing was run.`,
    retryable: false,
  });
}

/** The generation with the text-written calls of its model's family repaired as described above; or the error, or itself. */
export function repairTextToolCalls(generation: AiTurn, request: ChatRequest): AiTurn | AiCallError {
  const parser = textToolCallParserFor(request.model ?? "");
  const tools = declaredTools(request);
  if (parser === null || tools.length === 0) {
    return generation;
  }
  const own = aiMessageToolUses(generation.message).length > 0;
  const parts: AiContent[] = [];
  const recovered: AiContent[] = [];
  let touched = false;
  for (const part of generation.message.content) {
    if (part.kind !== "text") {
      parts.push(part);
      continue;
    }
    const read = parser.parse(part.text);
    if (!read.found) {
      parts.push(part);
      continue;
    }
    touched = true;
    if (!own) {
      if (read.problem !== null) {
        return toolCallAsText(read.problem);
      }
      if (read.calls.length === 0) {
        return toolCallAsText("only a marker, no call");
      }
      for (const call of read.calls) {
        const use = fitted(call, tools);
        if (typeof use === "string") {
          return toolCallAsText(use);
        }
        recovered.push(use);
      }
    }
    // markup next to real calls is a leaked marker; recovered calls replace their text
    if (read.text.trim() !== "") {
      parts.push({ ...part, text: read.text });
    }
  }
  if (!touched) {
    return generation;
  }
  const content = [...parts, ...recovered];
  try {
    return AiTurnSchema.parse({
      ...generation,
      message: AiMessageSchema.parse({
        ...generation.message,
        content: content.length > 0 ? content : [{ kind: "text", text: "" }],
      }),
      stopReason: recovered.length > 0 ? AiStopReason.ToolUse : generation.stopReason,
    });
  } catch (error) {
    return toolCallAsText(error instanceof Error ? error.message : String(error));
  }
}

/** A stream with `repairTextToolCalls` applied to its terminal generation. */
export async function* repairedStream(source: AsyncGenerator<AiStreamEvent>, request: ChatRequest): AsyncGenerator<AiStreamEvent> {
  for await (const event of source) {
    yield isAiTurn(event) && !isAiCallError(event) ? repairTextToolCalls(event, request) : event;
  }
}
