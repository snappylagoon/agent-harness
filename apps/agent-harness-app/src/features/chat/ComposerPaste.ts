import { mediaTypeFor, mediaTypeForPath, newId } from "@agent-harness/core/BrowserInput";

export const PasteDecisionKind = { NativeInline: "native_inline", Attachments: "attachments", Unsupported: "unsupported" } as const;
export const PASTE_TEXT_CHARACTERS = 2500;
export const PASTE_TEXT_LINES = 100;
export const PASTE_FILE_BYTES = 32 * 1024 * 1024;

export type PasteSnapshot = { readonly text: string; readonly files: readonly File[]; readonly hasOtherContent: boolean };
export type PasteDecision =
  | { readonly kind: typeof PasteDecisionKind.NativeInline; readonly files: readonly File[]; readonly notice: string | null }
  | { readonly kind: typeof PasteDecisionKind.Attachments; readonly files: readonly File[]; readonly notice: string }
  | { readonly kind: typeof PasteDecisionKind.Unsupported; readonly files: readonly File[]; readonly notice: string };

const pastedTexts = new WeakMap<File, string>();
export const pastedTextOf = (file: File): string | undefined => pastedTexts.get(file);

/** Each gesture gets its own stable File identity, even when a test/platform reuses a Blob. */
export function stageFile(file: File): File {
  let type = file.type;
  if (type === "") { try { type = mediaTypeForPath(file.name).mediaType; } catch { /* Server remains authoritative for unknown types. */ } }
  let name = file.name;
  if (name === "") { try { name = `pasted-image-${newId()}.${mediaTypeFor(type).extensions[0]?.slice(1) ?? "bin"}`; } catch { name = "pasted-file.bin"; } }
  const copy = new File([file], name, { type, lastModified: file.lastModified });
  const text = pastedTexts.get(file);
  if (text !== undefined) pastedTexts.set(copy, text);
  return copy;
}

/** Advisory known limits only; session/store policy is still validated by the server on Send. */
export function fileBlockReason(file: File, capabilities: Readonly<Record<string, unknown>> | undefined, batch: readonly File[] = [file]): string | null {
  if (file.size > PASTE_FILE_BYTES) return `${file.name} exceeds the 32 MiB file limit.`;
  let medium: string;
  let canonicalType: string;
  try { const entry = mediaTypeFor(file.type); medium = entry.medium; canonicalType = entry.mediaType; } catch { return `${file.name} has an unsupported type for a message attachment.`; }
  if (medium === "text") return null;
  if (file.size === 0) return `${file.name} is empty and cannot be sent as a binary attachment.`;
  const input = capabilities?.["input"] as { modalities?: unknown; limits?: Record<string, { formats?: readonly string[]; maxBytes?: number; maxItems?: number }> } | undefined;
  if (Array.isArray(input?.modalities) && !input.modalities.includes(medium)) return `${file.name}: the selected model does not accept ${medium} attachments.`;
  const limits = input?.limits?.[medium];
  if (limits?.maxBytes !== undefined && file.size > limits.maxBytes) return `${file.name} exceeds the selected model's file size limit.`;
  if (limits?.formats !== undefined && !limits.formats.includes(canonicalType)) return `${file.name}: the selected model does not accept this format.`;
  if (limits?.maxItems !== undefined && batch.filter((one) => { try { return mediaTypeFor(one.type).medium === medium; } catch { return false; } }).length > limits.maxItems) return `${file.name}: too many ${medium} attachments for the selected model.`;
  return null;
}

/** Read both overlapping DataTransfer views once, synchronously inside the user's paste. */
export function snapshotPaste(data: Pick<DataTransfer, "items" | "files" | "getData" | "types">): PasteSnapshot {
  const items = Array.from(data.items ?? []).filter((item) => item.kind === "file").map((item) => item.getAsFile()).filter((file): file is File => file !== null);
  return { text: data.getData("text/plain"), files: items.length > 0 ? items : Array.from(data.files ?? []), hasOtherContent: Array.from(data.types ?? []).some((type) => type !== "text/plain" && type.toLowerCase() !== "files") };
}

export function classifyPaste(snapshot: PasteSnapshot, names: readonly string[], inline = false): PasteDecision {
  const text = snapshot.text.replace(/\r\n?/g, "\n");
  if (!inline && text.length > PASTE_FILE_BYTES) return { kind: PasteDecisionKind.NativeInline, files: snapshot.files, notice: "Pasted text stays inline because it exceeds the attachment limit." };
  let characters = 0;
  let lines = text === "" ? 0 : 1;
  let malformed = false;
  for (const point of text) {
    characters += 1;
    if (point === "\n") lines += 1;
    const code = point.codePointAt(0)!;
    if (code >= 0xd800 && code <= 0xdfff) malformed = true;
  }
  if (!inline && (characters > PASTE_TEXT_CHARACTERS || lines > PASTE_TEXT_LINES)) {
    if (malformed || new TextEncoder().encode(text).length > PASTE_FILE_BYTES) {
      return { kind: PasteDecisionKind.NativeInline, files: snapshot.files, notice: "Pasted text stays inline because it cannot be attached without changing it or exceeding the file limit." };
    }
    let name = "pasted-text.txt";
    let number = 2;
    while (names.includes(name)) name = `pasted-text-${number++}.txt`;
    const file = new File([text], name, { type: "text/plain;charset=utf-8" });
    pastedTexts.set(file, text);
    return { kind: PasteDecisionKind.Attachments, files: [...snapshot.files, file], notice: "Pasted text attached; uploads when sent." };
  }
  if (text === "" && snapshot.files.length === 0 && snapshot.hasOtherContent) {
    return { kind: PasteDecisionKind.Unsupported, files: [], notice: "This clipboard format has no plain text or readable file. Copy as plain text to paste it here." };
  }
  return { kind: PasteDecisionKind.NativeInline, files: snapshot.files, notice: null };
}
