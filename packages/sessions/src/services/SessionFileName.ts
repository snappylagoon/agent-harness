/** What an attachment is called and what type it is taken to be: the two inputs of `attachFile` that need cleaning. */
import { mediaTypeFor } from "@agent-harness/core";
import { bareMediaType } from "../files/Extractor";
import type { FileExtractors } from "../files/Extractor";

/** The longest name kept, in characters. */
export const FILE_NAME_MAX = 255;

/** The name used when nothing usable is left of the one given. */
export const FILE_NAME_FALLBACK = "file";

/** The type a file of no known type is stored as. */
export const FILE_FALLBACK_TYPE = "application/octet-stream";

const CONTROL = /[\u0000-\u001f\u007f-\u009f]/g;
const SEPARATORS = /[\\/]+/g;

/**
 * A name that is only for display: control characters removed, a path separator turned into `_`, edges trimmed, the length
 * capped; never empty, and never only dots.
 */
export function sanitizedFileName(name: string): string {
  const cleaned = name.replace(CONTROL, "").replace(SEPARATORS, "_").trim();
  const capped = [...cleaned].slice(0, FILE_NAME_MAX).join("").trim();
  return capped === "" || /^\.+$/.test(capped) ? FILE_NAME_FALLBACK : capped;
}

/**
 * The registry's spelling of `mediaType` (parameters dropped, aliases resolved). A type the registry does not know but an extractor
 * takes (a presentation: no provider takes it) is kept as it is, lower case, so it can be ingested; any other is the fallback type.
 */
export function storedMediaType(mediaType: string, extractors: Pick<FileExtractors, "find"> | null = null): string {
  try {
    return mediaTypeFor(mediaType).mediaType;
  } catch {
    return extractors?.find(mediaType) === undefined ? FILE_FALLBACK_TYPE : bareMediaType(mediaType);
  }
}
