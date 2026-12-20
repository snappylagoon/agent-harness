import { mediaTypeFor } from "@agent-harness/core";
import { bareMediaType } from "../files/Extractor";
import type { FileExtractors } from "../files/Extractor";

export const FILE_NAME_MAX = 255;

export const FILE_NAME_FALLBACK = "file";

export const FILE_FALLBACK_TYPE = "application/octet-stream";

const CONTROL = /[\u0000-\u001f\u007f-\u009f]/g;
const SEPARATORS = /[\\/]+/g;

export function sanitizedFileName(name: string): string {
  const cleaned = name.replace(CONTROL, "").replace(SEPARATORS, "_").trim();
  const capped = [...cleaned].slice(0, FILE_NAME_MAX).join("").trim();
  return capped === "" || /^\.+$/.test(capped) ? FILE_NAME_FALLBACK : capped;
}

export function storedMediaType(mediaType: string, extractors: Pick<FileExtractors, "find"> | null = null): string {
  try {
    return mediaTypeFor(mediaType).mediaType;
  } catch {
    return extractors?.find(mediaType) === undefined ? FILE_FALLBACK_TYPE : bareMediaType(mediaType);
  }
}
