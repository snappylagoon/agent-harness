
export const FILE_VIEW_DEFAULT_BYTES = 1_048_576;

export const FILE_VIEW_MAX_BYTES = 2_097_152;

export const BINARY_SNIFF_BYTES = 8192;

export const LineEnding = {
  Lf: "lf",
  Crlf: "crlf",
  Mixed: "mixed",
} as const;
export type LineEnding = (typeof LineEnding)[keyof typeof LineEnding];
