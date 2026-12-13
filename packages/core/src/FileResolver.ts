/**
 * Turning a stored attachment into what a binding takes, just before the call and never stored.
 *
 * A message holds a reference (`stored_file`, Messages.ts). `IAiFileResolver` is the one thing that knows how to follow it:
 * the sessions layer implements it on the file store. `resolveStoredFiles` is where it is used: the loop calls it on the
 * messages before it builds the chat request, so the engine and the bindings stay unaware of the store. The outgoing request
 * carries the bytes (or text); the stored transcript and the `model.requested` event keep the references (`restoreStoredFiles`),
 * so replay is byte-stable.
 *
 * What a file becomes is decided by `aiFileDelivery`, from the model's capabilities and the file's media type and size, before
 * any byte is fetched.
 */

import { AiCallErrorKind } from "./Errors";
import type { AiCallError } from "./Errors";
import { aiCallError, isAiCallError } from "./generation/Result";
import { AiFileMedium, documentNameFrom, mediaTypeFor } from "./Media";
import { AiFileSchema, AiMessageSchema, AiTextSchema } from "./Messages";
import type { AiContent, AiFile, AiMessage, AiStoredFile } from "./Messages";
import { accepts, mediaLimitViolation, mediaLimits, textLimits } from "./models/Capabilities";
import type { AiModelCapabilities } from "./models/Capabilities";
import { escapeTags } from "./operations/Inputs";
import { shown, wellFormedPrefix } from "./Truncate";

/** The most characters of one stored text file a model is handed (the rest is marked as not shown). */
export const STORED_FILE_TEXT_CHARS = 100_000;

/** A file part whose source is a stored reference. */
export type AiStoredFileRef = AiFile & { readonly source: AiStoredFile };

export function isStoredFileRef(part: AiContent): part is AiStoredFileRef {
  return part.kind === "file" && part.source.kind === "stored_file";
}

/**
 * Follows a `stored_file` reference for one call. Returns what the model is sent in its place: a `file` part with inline
 * bytes, or a `text` part; or the `request` error that ends the call (`file_not_found`, `file_unsupported`).
 */
export interface IAiFileResolver {
  resolve(file: AiStoredFileRef, capabilities: AiModelCapabilities): Promise<AiContent | AiCallError>;
}

/** How a stored file reaches a model: its bytes, a text part, or not at all (`reason` names why). */
export type AiFileDelivery =
  | { readonly kind: "bytes" }
  | { readonly kind: "text" }
  | { readonly kind: "refused"; readonly reason: string };

/** Whether a media type is text a model can read as it is: `text/*` and the text rows of the registry (markdown, csv, json, xml, html, yaml). */
export function isTextLikeMediaType(mediaType: string): boolean {
  try {
    return mediaTypeFor(mediaType).medium === AiFileMedium.Text;
  } catch {
    return false;
  }
}

/**
 * What to do with a stored file for a model, from the row's size and media type alone (no fetch). A text-like file is sent as
 * a labelled text part, whatever the model takes (every binding reads text, and the file's name travels with it); another
 * file goes as bytes when the model takes its medium and its limits (`mediaLimitViolation`); anything else is refused, with
 * the reason. This is the one place an extractor of documents (PDF, Office) will plug in: a refused document is where its
 * text would be offered instead (docs/FILES.md).
 */
export function aiFileDelivery(
  capabilities: AiModelCapabilities,
  file: { readonly mediaType: string; readonly bytes: number },
): AiFileDelivery {
  let medium: AiFileMedium;
  try {
    medium = mediaTypeFor(file.mediaType).medium;
  } catch {
    return { kind: "refused", reason: `no model takes files of type ${file.mediaType}` };
  }
  if (medium === AiFileMedium.Text) {
    return { kind: "text" };
  }
  if (!accepts(capabilities, medium)) {
    return { kind: "refused", reason: `the model takes no ${medium} files` };
  }
  const violation = mediaLimitViolation(mediaLimits(capabilities, medium), { mediaType: file.mediaType, bytes: file.bytes });
  return violation === null ? { kind: "bytes" } : { kind: "refused", reason: violation };
}

const OUR_TAG = /<(\s*\/?\s*)file(?![\w-])/gi;

/** A stored text file as the text part a model reads: under its name, whole or cut (`shown`), unable to close its own block. */
export function storedFileTextPart(
  file: { readonly name: string; readonly mediaType: string },
  text: string,
  capabilities: AiModelCapabilities,
): AiContent {
  const limit = Math.min(STORED_FILE_TEXT_CHARS, textLimits(capabilities).maxChars ?? STORED_FILE_TEXT_CHARS);
  const body = shown(text, limit).replace(OUR_TAG, "&lt;$1file");
  const name = JSON.stringify(file.name.replace(/[\r\n]+/g, " "));
  return AiTextSchema.parse({ text: `<file name=${name} media_type=${JSON.stringify(file.mediaType)}>\n${body}\n</file>` });
}

/** The inline bytes part for a stored file that goes as bytes. */
export function storedFileBytesPart(ref: AiStoredFileRef, data: Uint8Array): AiContent {
  return AiFileSchema.parse({ mediaType: ref.mediaType, source: { kind: "bytes", data }, name: ref.name });
}

/**
 * The reference to put in a message for a stored file: its media type, a name (a text or document file is named as such files
 * must be: letters, digits, single spaces, hyphens, brackets) and the `stored_file` source. Throws for a media type no model takes.
 */
export function aiFileRefOf(file: { readonly id: string; readonly name: string; readonly mediaType: string; readonly sha256: string }): AiFile {
  const entry = mediaTypeFor(file.mediaType);
  const named = entry.medium === AiFileMedium.Text || entry.medium === AiFileMedium.File;
  return AiFileSchema.parse({
    mediaType: entry.mediaType,
    name: named ? documentNameFrom(file.name) : file.name,
    source: { kind: "stored_file", fileId: file.id, sha256: file.sha256 },
  });
}

/**
 * A window of a file's text, characters `from` to `to`, cut to `cap` characters (`shown`) and with the tags of ours defused
 * (`escapeTags`): what a tool shows a model. `cutAt` is the offset to read on from when the cap cut the window, else null.
 */
export function storedFileExcerpt(
  text: string,
  window: { readonly from?: number | null; readonly to?: number | null },
  cap: number,
): { readonly text: string; readonly from: number; readonly cutAt: number | null } {
  const from = Math.min(window.from ?? 0, text.length);
  const to = Math.min(window.to ?? text.length, text.length);
  const slice = to > from ? text.slice(from, to) : "";
  const head = wellFormedPrefix(slice, cap);
  return { text: escapeTags(shown(slice, cap)), from, cutAt: head.length < slice.length ? from + head.length : null };
}

/** A `request` error for a stored file, under one of the shared codes. */
export function storedFileError(code: string, message: string): AiCallError {
  return aiCallError({ kind: AiCallErrorKind.Request, code, message, retryable: false });
}

/** What each resolved part was before it was resolved, to put the references back where the bytes must not go (a record). */
export type AiStoredFileRestore = { readonly bytes: Map<Uint8Array, AiContent>; readonly texts: Map<string, AiContent> };

/** The messages with every stored reference resolved, and how to put the references back; or the error that ends the call. */
export type AiResolvedFiles = { readonly messages: readonly AiMessage[]; readonly restore: AiStoredFileRestore } | AiCallError;

/** Whether any sent message carries a stored reference. */
export function carriesStoredFile(messages: readonly AiMessage[]): boolean {
  return messages.some((message) => message.role.sent && message.content.some(isStoredFileRef));
}

/**
 * The messages with each stored file of a sent message resolved on the way to the model: a message with no reference is
 * the same value. The agent calls it before `toChatRequest` (which refuses a reference: a resolver turns it into bytes before
 * conversion), so the engine and the bindings stay unaware of the store. `capabilities` is the model's, which says what a
 * file becomes (`aiFileDelivery`).
 */
export async function resolveStoredFiles(
  messages: readonly AiMessage[],
  resolver: IAiFileResolver,
  capabilities: AiModelCapabilities,
): Promise<AiResolvedFiles> {
  const restore: AiStoredFileRestore = { bytes: new Map(), texts: new Map() };
  const out: AiMessage[] = [];
  for (const message of messages) {
    if (!message.role.sent || !message.content.some(isStoredFileRef)) {
      out.push(message);
      continue;
    }
    const content: AiContent[] = [];
    for (const part of message.content) {
      if (!isStoredFileRef(part)) {
        content.push(part);
        continue;
      }
      const given = await resolver.resolve(part, capabilities);
      if (isAiCallError(given)) {
        return given;
      }
      if (given.kind === "file" && given.source.kind === "bytes") {
        restore.bytes.set(given.source.data, part);
      } else if (given.kind === "text") {
        restore.texts.set(given.text, part);
      }
      content.push(given);
    }
    out.push(AiMessageSchema.parse({ id: message.id, role: message.role, content, caller: message.caller }));
  }
  return { messages: out, restore };
}

/** The messages with each resolved part put back as the reference it came from: what a record keeps, never the bytes. */
export function restoreStoredFiles(messages: readonly AiMessage[], restore: AiStoredFileRestore): readonly AiMessage[] {
  const back = (part: AiContent): AiContent => {
    if (part.kind === "file" && part.source.kind === "bytes") {
      return restore.bytes.get(part.source.data) ?? part;
    }
    return part.kind === "text" ? (restore.texts.get(part.text) ?? part) : part;
  };
  return messages.map((message) => {
    const content = message.content.map(back);
    return content.some((part, index) => part !== message.content[index])
      ? AiMessageSchema.parse({ id: message.id, role: message.role, content, caller: message.caller })
      : message;
  });
}
