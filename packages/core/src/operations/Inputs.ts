import type { AiCaller } from "../Caller";
import type { AiInput } from "../Client";
import { TextSourceKind } from "@agent-harness/protocol/TextSourceKind";
import { AiRole, aiIsDisplayOnlyPart, aiMessageFromText, aiMessageWithId } from "../Messages";
import type { AiMessage } from "../Messages";
import { shown } from "../Truncate";

/**
 * What an operation is given: free text, messages or a conversation, as the one conversation it reads.
 *
 * A `string` is one user message, a message or an array of messages is a conversation, and an `AiConversation` (anything with `messages`) contributes its messages. Every message is named, because an operation that says which messages it
 * covers or came from must have names to say: a message with no id is given `m<position>`, and an id that is taken is
 * never reused.
 */
export type AiOperationInput = AiInput | AiConversation;

/** A conversation as an operation reads it: the messages, whatever else the value carries. */
export type AiConversation = { readonly messages: readonly AiMessage[] };

/** Applied to what was said (never to ids or roles) before it is sent. */
export type AiRedact = (text: string) => string;

/** The most of one tool result a transcript shows, unless the caller says otherwise. */
export const TOOL_RESULT_CHARS = 2000;

/** An input that is not text, messages or a context, in words. */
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

/** The conversation `input` is, every message with an id. */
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

/** Whom a conversation is answering: the caller of its latest user message. */
export function answering(messages: readonly AiMessage[]): AiCaller | null {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message !== undefined && message.role === AiRole.USER) {
      return message.caller;
    }
  }
  return null;
}

/**
 * Every tag an operation or the harness writes around data a model reads: the one list. A tag added to a prompt, or around a
 * kept message, is added here, so that nothing inside the block can write it (`neutral`).
 */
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

// an opening or a closing tag of ours, with any space the tags allow (`<  /said >`), as far as its name
const OURS = new RegExp(String.raw`<(\s*/?\s*)(${DATA_TAGS.join("|")})(?![\w-])`, "gi");
// every way a line can end, to a model: a lone carriage return, the next-line and separator characters, a form feed
const LINE_ENDS = new RegExp(String.raw`\r\n|[\r\n\v\f\u0085  ]`, "g");

/**
 * `text` as data: it cannot open or close a block of ours (a tag of `DATA_TAGS` is written `&lt;...`), and a line break in
 * it, of any kind, cannot start a transcript line (`[id] role: ...`) of its own: what a message says is never what the
 * transcript says.
 */
export function neutral(text: string): string {
  return text.replace(OURS, "&lt;$1$2").replace(LINE_ENDS, "\n    ");
}

/** `text` with every tag of `DATA_TAGS` defused (`&lt;...`), and nothing else changed: its line breaks stay as written. */
export function escapeTags(text: string): string {
  return text.replace(OURS, "&lt;$1$2");
}

/**
 * A kept message as a block: `<said id="...">`, whose text cannot close it or open another. The text is word for word: only
 * a tag of ours is defused, and its line breaks stay as written (a block is not a transcript: no line of it starts a
 * message, so `neutral`'s indent of every line break is not needed here, and would change what the person wrote). The id is
 * a name, neutralised whole.
 */
export function saidBlock(id: string, text: string): string {
  return `<said id=${JSON.stringify(neutral(id))}>\n${escapeTags(text)}\n</said>`;
}

/**
 * The id a model's entry names, or null (`keep_messages`, `from_messages`, the ids a judge answers with). Small models copy the transcript line instead of the bare id: `[b1]`,
 * `[b1] user: The test ...`, `b1:`, `id b1`. The entry itself, the text between its leading brackets, then its first two words
 * are tried, and the first that is one of `known` wins: an id never has to be guessed, it is found among the ids of the span.
 */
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

/** What a transcript is written with. */
export type TranscriptOptions = {
  /** Applied to what was said (never to ids or roles). */
  readonly redact?: AiRedact | null;
  /** The most of one tool result shown; the rest is marked as not shown (default `TOOL_RESULT_CHARS`). */
  readonly toolResultChars?: number;
};

/**
 * The conversation as text a model reads, each message under its id: `[id] role: text`. `redact` is applied to what
 * was said (the text, a tool's result), never to ids or roles, so what an operation names stays what it was given.
 * A tool result longer than `toolResultChars` is cut and the cut is marked (`shown`).
 */
export function transcript(messages: readonly AiMessage[], options: TranscriptOptions = {}): string {
  const redact = options.redact;
  const limit = options.toolResultChars ?? TOOL_RESULT_CHARS;
  const clean = (text: string): string => neutral(redact ? redact(text) : text);
  const lines: string[] = [];
  for (const message of messages) {
    const parts: string[] = [];
    for (const part of message.content) {
      if (aiIsDisplayOnlyPart(part)) {
        // the typed line of a prompt command: its expansion, the next part, is what was said
        continue;
      }
      if (part.kind === "text" && part.source?.kind === TextSourceKind.Skill) {
        // a skill body the host added: named, not repeated (up to 20,000 characters a message would flood a summary or a fact list; a summary keeps the newest bodies itself)
        parts.push(`(loaded the skill ${clean(part.source.name)})`);
      } else if (part.kind === "text") {
        parts.push(clean(part.text));
      } else if (part.kind === "file") {
        // the name and the type, never the bytes: a summary may mention the attachment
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
