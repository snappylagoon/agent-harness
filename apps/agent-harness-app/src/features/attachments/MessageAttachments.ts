import { asArray, asDict, asString } from "../../lib/Json";
import type { Dict } from "../../lib/Json";

export type MessageAttachment = { readonly fileId: string; readonly name: string; readonly mediaType: string };
export type MessageReference = { readonly kind: string; readonly id: string; readonly label?: string };
export type UserMessageView = {
  readonly messageId: string | null;
  readonly text: string;
  readonly attachments: readonly MessageAttachment[];
  readonly skills?: readonly string[];
  readonly prompts?: readonly string[];
  readonly references?: readonly MessageReference[];
};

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

export function referencesOf(message: Dict): MessageReference[] {
  return asArray(message["references"]).flatMap((raw) => {
    const ref = asDict(raw);
    const kind = asString(ref["kind"]);
    const id = asString(ref["id"]);
    const label = asString(ref["label"]);
    return kind !== "" && id !== "" ? [{ kind, id, ...(label === "" ? {} : { label }) }] : [];
  });
}
