import { asArray, asDict, asString } from "../../lib/Json";
import type { Dict } from "../../lib/Json";

/** References belong to the message content, never to the session's file listing. */
export type MessageAttachment = { readonly fileId: string; readonly name: string; readonly mediaType: string };
/** Live events have an index, but no persisted message id; history fills it in. */
export type UserMessageView = { readonly messageId: string | null; readonly text: string; readonly attachments: readonly MessageAttachment[]; /** The skills the message loaded (one chip each); the text is only what was typed. */ readonly skills?: readonly string[] };

export function attachmentsOf(message: Dict): MessageAttachment[] {
  return asArray(message["content"]).flatMap((raw) => {
    const part = asDict(raw);
    const source = asDict(part["source"]);
    const fileId = asString(source["fileId"]);
    return part["kind"] === "file" && source["kind"] === "stored_file" && fileId !== ""
      ? [{ fileId, name: asString(part["name"], "Attachment"), mediaType: asString(part["mediaType"], "application/octet-stream") }]
      : [];
  });
}
