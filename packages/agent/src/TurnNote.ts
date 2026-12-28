import { z } from "zod";

import { AiRole, AiMessageSchema } from "@agent-harness/core/Authoring";
import type { AiMessage } from "@agent-harness/core/Authoring";

import { compactionsOf, summariesOf } from "./records/Messages";

export const AiTurnNoteSchema = z.strictObject({
  name: z.string().min(1),
  text: z.string().min(1),
  idle: z.boolean().default(false),
  always: z.boolean().optional(),
  sections: z.strictObject({ always: z.array(z.string()), idle: z.array(z.string()) }).optional(),
});
export type AiTurnNote = z.infer<typeof AiTurnNoteSchema>;

export function aiTurnNotePart(note: AiTurnNote): string {
  return `<note name="${note.name}">\n${note.text}\n</note>`;
}

export const AI_SYSTEM_REMINDER = "system_reminder";

export type AiTurnNotes = AiTurnNote | readonly AiTurnNote[];

/** The top-level keys of a sectioned note's YAML, each with its indented lines. */
export function aiNoteSections(text: string): Map<string, string> {
  const found = new Map<string, string>();
  let key: string | null = null;
  for (const line of text.split("\n")) {
    const top = /^([a-z_]+):/.exec(line);
    if (top !== null) {
      key = top[1] as string;
      found.set(key, line);
    } else if (key !== null) {
      found.set(key, `${found.get(key)}
${line}`);
    }
  }
  return found;
}

/** The latest text of every section of the notes called `name` that the model still sees. */
export function aiToldSections(history: readonly AiMessage[], name: string): Map<string, string> {
  const open = `<note name="${name}">
`;
  const gone = new Set([...compactionsOf(history), ...summariesOf(history).values()].flatMap((record) => record.covers));
  const told = new Map<string, string>();
  for (const message of history) {
    if (message.role !== AiRole.USER || (message.id !== null && gone.has(message.id))) {
      continue;
    }
    for (const text of leadingNotes(message)) {
      if (!text.startsWith(open)) continue;
      for (const [key, section] of aiNoteSections(text.slice(open.length, -"\n</note>".length))) {
        told.set(key, section);
      }
    }
  }
  return told;
}

function changedSections(note: AiTurnNote, history: readonly AiMessage[]): string {
  const told = aiToldSections(history, note.name);
  return [...aiNoteSections(note.text)]
    .filter(([key, section]) => {
      if (note.sections?.always.includes(key)) return true;
      const before = told.get(key);
      return before !== section && !(before === undefined && note.sections?.idle.includes(key));
    })
    .map(([, section]) => section)
    .join("\n");
}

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
    if (note.sections !== undefined) {
      const text = changedSections(note, history);
      if (text !== "") parts.push({ kind: "text", text: aiTurnNotePart({ ...note, text }) });
      continue;
    }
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
