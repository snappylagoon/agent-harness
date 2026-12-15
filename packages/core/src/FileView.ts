/** What `files.view` (the read-only file viewer) reads: the byte caps and the line-ending kinds. */

/** The cap when the caller names none. */
export const FILE_VIEW_DEFAULT_BYTES = 1_048_576;

/** The most a caller may raise the cap to; a larger `maxBytes` is clamped to it. */
export const FILE_VIEW_MAX_BYTES = 2_097_152;

/** How many leading bytes are checked for a NUL byte to tell a binary file. */
export const BINARY_SNIFF_BYTES = 8192;

export const LineEnding = {
  Lf: "lf",
  Crlf: "crlf",
  Mixed: "mixed",
} as const;
export type LineEnding = (typeof LineEnding)[keyof typeof LineEnding];
