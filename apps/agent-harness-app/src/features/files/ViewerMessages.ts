import { isAgentError } from "@agent-harness/client-sdk";
import { AiErrorCode } from "@agent-harness/core/ErrorCodes";


type Reason = { readonly code: string; readonly size?: number; readonly maxBytes?: number };

const num = (value: unknown): number | undefined => (typeof value === "number" && Number.isFinite(value) ? value : undefined);

export function reasonOf(error: unknown): string {
  if (!isAgentError(error)) {
    return JSON.stringify({ code: "" } satisfies Reason);
  }
  const size = num(error.details?.["size"]);
  const maxBytes = num(error.details?.["maxBytes"]);
  return JSON.stringify({ code: error.code, ...(size === undefined ? {} : { size }), ...(maxBytes === undefined ? {} : { maxBytes }) } satisfies Reason);
}

export function humanBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function messageFor(reason: string): string {
  let parsed: Reason = { code: "" };
  try {
    parsed = JSON.parse(reason) as Reason;
  } catch {
  }
  switch (parsed.code) {
    case AiErrorCode.PathNotGranted:
      return "This file is not in a folder you granted.";
    case AiErrorCode.FileTooLarge:
      return parsed.size !== undefined && parsed.maxBytes !== undefined ? `Too large to open (${humanBytes(parsed.size)}, limit ${humanBytes(parsed.maxBytes)}).` : "Too large to open.";
    case AiErrorCode.BinaryFile:
      return "Binary file: not shown.";
    default:
      return "The file could not be read.";
  }
}
