import type { AiCaller } from "../Caller";
import type { AiInput } from "../Client";
import { TextSourceKind } from "@agent-harness/protocol/TextSourceKind";
import { AiRole, aiIsDisplayOnlyPart, aiMessageFromText, aiMessageWithId } from "../Messages";
import type { AiMessage } from "../Messages";
import { shown } from "../Truncate";

export type AiOperationInput = AiInput | AiConversation;

export type AiConversation = { readonly messages: readonly AiMessage[] };

export type AiRedact = (text: string) => string;

export const TOOL_RESULT_CHARS = 2000;

export class AiOperationInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AiOperationInputError";
  }
}

function isMessage(value: unknown): value is AiMessage {
  return typeof value === "object" && value !== null && "role" in value && "content" in value;
}

function isConversation(value: unknown): value is AiConversation {
  return typeof value === "object" && value !== null && "messages" in value && "settings" in value && !("role" in value);
}

export function messagesOf(input: AiOperationInput): readonly AiMessage[] {
  let messages: readonly unknown[];
  if (typeof input === "string") {
    messages = [aiMessageFromText(AiRole.USER, input)];
  } else if (Array.isArray(input)) {
    messages = [...input];
  } else if (isMessage(input)) {
    messages = [input];
  } else if (isConversation(input)) {
    messages = [...input.messages];
  } else {
    throw new AiOperationInputError(`an operation reads text, messages or a conversation, not ${typeof input}`);
  }
  if (messages.length === 0 || !messages.every(isMessage)) {
    throw new AiOperationInputError("an operation reads at least one message");
  }
  const given = messages as readonly AiMessage[];
  const taken = new Set(given.map((message) => message.id).filter((id): id is string => id !== null));
  return given.map((message, index): AiMessage => {
    if (message.id !== null) {
      return message;
    }
    let candidate = `m${index + 1}`;
    while (taken.has(candidate)) {
      candidate += "_";
    }
    taken.add(candidate);
    return aiMessageWithId(message, candidate);
  });
}

export function answering(messages: readonly AiMessage[]): AiCaller | null {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message !== undefined && message.role === AiRole.USER) {
      return message.caller;
    }
  }
  return null;
}

export const DATA_TAGS = [
  "text",
  "conversation",
  "background",
  "question",
  "known",
  "about",
  "previous_summary",
  "request",
  "facts",
  "new_fact",
  "kept_facts",
  "said",
  "labels",
  "recent",
  "tools",
  "skills",
  "loaded",
] as const;

const OURS = new RegExp(String.raw`<(\s*/?\s*)(${DATA_TAGS.join("|")})(?![\w-])`, "gi");
const LINE_ENDS = new RegExp(String.raw`\r\n|[\r\n\v\f\u0085  ]`, "g");

export function neutral(text: string): string {
  return text.replace(OURS, "&lt;$1$2").replace(LINE_ENDS, "\n    ");
}

export function escapeTags(text: string): string {
  return text.replace(OURS, "&lt;$1$2");
}

export function saidBlock(id: string, text: string): string {
  return `<said id=${JSON.stringify(neutral(id))}>\n${escapeTags(text)}\n</said>`;
}

export function idOf(raw: string, known: ReadonlySet<string>): string | null {
  const text = raw.trim();
  if (known.has(text)) {
    return text;
  }
  const bracketed = /^\[([^\]]+)\]/.exec(text)?.[1]?.trim();
  if (bracketed !== undefined && known.has(bracketed)) {
    return bracketed;
  }
  for (const word of text.split(/[\s:,;"'[\]()]+/).filter((one) => one !== "").slice(0, 2)) {
    if (known.has(word)) {
      return word;
    }
  }
  return null;
}

export type TranscriptOptions = {
  readonly redact?: AiRedact | null;
  readonly toolResultChars?: number;
};

export function transcript(messages: readonly AiMessage[], options: TranscriptOptions = {}): string {
  const redact = options.redact;
  const limit = options.toolResultChars ?? TOOL_RESULT_CHARS;
  const clean = (text: string): string => neutral(redact ? redact(text) : text);
  const lines: string[] = [];
  for (const message of messages) {
    const parts: string[] = [];
    for (const part of message.content) {
      if (aiIsDisplayOnlyPart(part)) {
        continue;
      }
      if (part.kind === "text" && part.source?.kind === TextSourceKind.Skill) {
        parts.push(`(loaded the skill ${clean(part.source.name)})`);
      } else if (part.kind === "text" && part.source?.kind === TextSourceKind.Prompt) {
        parts.push(`(used the prompt ${clean(part.source.name)})`);
      } else if (part.kind === "text") {
        parts.push(clean(part.text));
      } else if (part.kind === "file") {
        parts.push(`(attached the file ${clean(part.name ?? "file")}, ${part.mediaType})`);
      } else if (part.kind === "tool_use") {
        parts.push(`(called the tool ${neutral(part.name)})`);
      } else if (part.kind === "tool_result") {
        const output = redact ? redact(part.output) : part.output;
        parts.push(`(tool result${part.isError ? " (an error)" : ""}: ${neutral(shown(output, limit))})`);
      }
    }
    if (parts.length > 0) {
      lines.push(`[${neutral(String(message.id))}] ${message.role.value}: ${parts.join(" ")}`);
    }
  }
  return lines.join("\n");
}
