import { z } from "zod";

import { AiRole, AiMessageSchema } from "@agent-harness/core/Messages";
import type { AiMessage } from "@agent-harness/core/Messages";

export const AiTurnNoteSchema = z.strictObject({
  name: z.string().min(1),
  text: z.string().min(1),
  idle: z.boolean().default(false),
  always: z.boolean().optional(),
});
export type AiTurnNote = z.infer<typeof AiTurnNoteSchema>;

export function aiTurnNotePart(note: AiTurnNote): string {
  return `<note name="${note.name}">\n${note.text}\n</note>`;
}

export type AiTurnNotes = AiTurnNote | readonly AiTurnNote[];

function leadingNotes(message: AiMessage): string[] {
  const parts: string[] = [];
  for (const part of message.content) {
    if (part.kind !== "text" || !part.text.startsWith('<note name="')) {
      break;
    }
    parts.push(part.text);
  }
  return parts;
}

function lastNote(history: readonly AiMessage[], name: string): string | null {
  const open = `<note name="${name}">`;
  for (let index = history.length - 1; index >= 0; index -= 1) {
    const message = history[index] as AiMessage;
    if (message.role !== AiRole.USER) {
      continue;
    }
    const found = leadingNotes(message).find((text) => text.startsWith(open));
    if (found !== undefined) {
      return found;
    }
  }
  return null;
}

export function aiMessageWithTurnNotes(user: AiMessage, history: readonly AiMessage[], notes: AiTurnNotes | null): AiMessage {
  if (notes === null) {
    return user;
  }
  const list: readonly AiTurnNote[] = "name" in notes ? [notes] : notes;
  const parts: { kind: "text"; text: string }[] = [];
  for (const note of list) {
    const part = aiTurnNotePart(note);
    const told = lastNote(history, note.name);
    if (note.always === true || (told !== part && !(told === null && note.idle))) {
      parts.push({ kind: "text", text: part });
    }
  }
  return parts.length === 0 ? user : AiMessageSchema.parse({ ...user, content: [...parts, ...user.content] });
}

export function aiMessageWithTurnNote(user: AiMessage, history: readonly AiMessage[], note: AiTurnNote | null): AiMessage {
  return aiMessageWithTurnNotes(user, history, note);
}
