import { ClientEventKind } from "@agent-harness/protocol";
import { clientReporter } from "../lib/ClientReport";

export const NoticeResult = {
  Shown: "shown",
  SkippedStale: "skipped_stale",
  PermissionDenied: "permission_denied",
  Unsupported: "unsupported",
  Failed: "failed",
} as const;
export type NoticeResult = (typeof NoticeResult)[keyof typeof NoticeResult];

export function reportNotice(result: NoticeResult, detail?: unknown): void {
  const message = detail instanceof Error ? detail.message : typeof detail === "string" ? detail : undefined;
  clientReporter.report({ kind: ClientEventKind.Notice, name: result, ...(message === undefined ? {} : { message }) });
}
