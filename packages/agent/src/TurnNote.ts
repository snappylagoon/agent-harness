import { z } from "zod";

import { AiRole, AiMessageSchema } from "@agent-harness/core/Messages";
import type { AiMessage } from "@agent-harness/core/Messages";

/**
 * A turn note: a fact the host knows that is not the same for every session or every moment (the folders a person gave
 * the file tools), told to the model without putting it in the system text, where a change would make the whole request
 * cold for every session.
 *
 * Design: the note is a leading text part of the turn's own user message, so it is stored with that message and every later
 * turn replays it byte for byte (the history is never rewritten). It is written only when it differs from the last note of
 * the same name found in the history: the first turn tells it, an unchanged value emits nothing, a change emits the new
 * text once. `idle` is the value that needs no telling when nothing was told before (no folders given); it is still told
 * when it replaces an earlier note ("no folders any more").
 *
 * Trade-offs: the person's stored message carries the note (a client may show or hide it by its `<note name=...>` wrapper);
 * a history that is summarised or windowed away loses the note, so the next turn tells it again (a one-time miss in a
 * prefix that was being rewritten anyway); a CLI harness receives the latest note of each name through `conversationPrompt`.
 */
export const AiTurnNoteSchema = z.strictObject({
  /** Which fact it is: the note of another name is another note. */
  name: z.string().min(1),
  text: z.string().min(1),
  /** The note needs no telling when nothing was told before. */
  idle: z.boolean().default(false),
  /** When true, always attach this note to every new user message even if its text matches the previous turn. */
  always: z.boolean().optional(),
});
export type AiTurnNote = z.infer<typeof AiTurnNoteSchema>;

/** The text part a note is stored as. */
export function aiTurnNotePart(note: AiTurnNote): string {
  return `<note name="${note.name}">\n${note.text}\n</note>`;
}

/** One note or a list of them (the order given is the order they are written in). */
export type AiTurnNotes = AiTurnNote | readonly AiTurnNote[];

/** The note parts a message starts with (a note is a leading text part). */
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

/** The text of the last note named `name` in `history` (a leading text part of a user message), or null. */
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

/**
 * `user` with the notes that are not in the history as they are now, as its first text parts in the order given; else `user`.
 * A note is written when it differs from the last note of its name, or is the first and not idle.
 */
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

/** `aiMessageWithTurnNotes` for one note. */
export function aiMessageWithTurnNote(user: AiMessage, history: readonly AiMessage[], note: AiTurnNote | null): AiMessage {
  return aiMessageWithTurnNotes(user, history, note);
}
