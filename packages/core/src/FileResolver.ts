
import { AiCallErrorKind } from "./Errors";
import type { AiCallError } from "./Errors";
import { aiCallError, isAiCallError } from "./generation/Result";
import { AiFileMedium, documentNameFrom, mediaTypeFor } from "./Media";
import { AiFileSchema, AiMessageSchema, AiTextSchema } from "./Messages";
import type { AiContent, AiFile, AiMessage, AiStoredFile } from "./Messages";
import { accepts, mediaLimitViolation, mediaLimits, textInTextOut, textLimits } from "./models/Capabilities";
import type { AiModelCapabilities } from "./models/Capabilities";
import { escapeTags } from "./operations/Inputs";
import { shown, wellFormedPrefix } from "./Truncate";

export const STORED_FILE_TEXT_CHARS = 100_000;

export type AiStoredFileRef = AiFile & { readonly source: AiStoredFile };

export function isStoredFileRef(part: AiContent): part is AiStoredFileRef {
  return part.kind === "file" && part.source.kind === "stored_file";
}

export interface IAiFileResolver {
  resolve(file: AiStoredFileRef, capabilities: AiModelCapabilities): Promise<AiContent | AiCallError>;
}

export type AiFileDelivery =
  | { readonly kind: "bytes" }
  | { readonly kind: "text" }
  | { readonly kind: "refused"; readonly reason: string };

export function isTextLikeMediaType(mediaType: string): boolean {
  try {
    return mediaTypeFor(mediaType).medium === AiFileMedium.Text;
  } catch {
    return false;
  }
}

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

/** What a text-only prompt (a CLI harness) can show of a file: its text, within the same cap as any stored file. */
export const STORED_FILE_TEXT_CAPABILITIES: AiModelCapabilities = textInTextOut({
  contextTokens: STORED_FILE_TEXT_CHARS,
  outputTokens: 1,
});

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

export function storedFileBytesPart(ref: AiStoredFileRef, data: Uint8Array): AiContent {
  return AiFileSchema.parse({ mediaType: ref.mediaType, source: { kind: "bytes", data }, name: ref.name });
}

export function aiFileRefOf(file: { readonly id: string; readonly name: string; readonly mediaType: string; readonly sha256: string }): AiFile {
  const entry = mediaTypeFor(file.mediaType);
  const named = entry.medium === AiFileMedium.Text || entry.medium === AiFileMedium.File;
  return AiFileSchema.parse({
    mediaType: entry.mediaType,
    name: named ? documentNameFrom(file.name) : file.name,
    source: { kind: "stored_file", fileId: file.id, sha256: file.sha256 },
  });
}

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

export function storedFileError(code: string, message: string): AiCallError {
  return aiCallError({ kind: AiCallErrorKind.Request, code, message, retryable: false });
}

export type AiStoredFileRestore = { readonly bytes: Map<Uint8Array, AiContent>; readonly texts: Map<string, AiContent> };

export type AiResolvedFiles = { readonly messages: readonly AiMessage[]; readonly restore: AiStoredFileRestore } | AiCallError;

export function carriesStoredFile(messages: readonly AiMessage[]): boolean {
  return messages.some((message) => message.role.sent && message.content.some(isStoredFileRef));
}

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
