/**
 * The contract every CLI harness shares for what a person attaches (docs/HARNESSES.md, "Attachments"): the current message and
 * every steer either deliver a file (an image the CLI takes, or text inlined) or say in the prompt that it was not delivered.
 * Nothing is dropped silently.
 */
import { AiMessageSchema, type AiMessage, type AiText } from "@agent-harness/core/Authoring";

import type { AiAgentContext } from "../../records/Context";

/** How a CLI takes an image: in its input protocol, as a file argument, or not at all. */
export const CliImageInput = { Native: "native", File: "file", None: "none" } as const;
export type CliImageInput = (typeof CliImageInput)[keyof typeof CliImageInput];

export const CLI_IMAGE_TYPES: readonly string[] = ["image/png", "image/jpeg", "image/webp", "image/gif"];

type ContentPart = AiMessage["content"][number];
type FilePart = Extract<ContentPart, { kind: "file" }>;

const isText = (mediaType: string): boolean => mediaType.startsWith("text/") || mediaType === "application/json";

export const isCliImage = (part: FilePart): boolean => part.source.kind === "bytes" && CLI_IMAGE_TYPES.includes(part.mediaType);

function said(part: FilePart): AiText {
  const name = JSON.stringify(part.name ?? "file");
  if (part.source.kind === "bytes" && isText(part.mediaType)) {
    return { kind: "text", text: `[attachment ${name}]\n${Buffer.from(part.source.data).toString("utf8")}` };
  }
  const where = part.source.kind === "uri" ? ` It is at ${part.source.uri}.` : "";
  return { kind: "text", text: `[attachment ${name} (${part.mediaType}) was not delivered: this harness takes text and images.${where}]` };
}

/** The current turn's message with every file the harness cannot take turned into text. Stored messages keep their parts. */
export function announceAttachments(context: AiAgentContext, images: boolean): AiAgentContext {
  const first = context.turn.messages?.[0];
  if (first === undefined || !first.content.some((part) => part.kind === "file" && !(images && isCliImage(part)))) return context;
  const message = AiMessageSchema.parse({ ...first, content: first.content.map((part) => (part.kind === "file" && !(images && isCliImage(part)) ? said(part) : part)) });
  const swap = (all: readonly AiMessage[]) => all.map((one) => (one === first ? message : one));
  return { ...context, messages: swap(context.messages), turn: { ...context.turn, messages: swap(context.turn.messages) } } as AiAgentContext;
}
