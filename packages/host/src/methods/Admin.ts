
import type { AiCaller } from "@agent-harness/core";
import { AiErrorCode } from "@agent-harness/core";
import { liveAccess } from "@agent-harness/plugin-seams/Access";
import type { BackgroundDrain, FileBlobReport } from "@agent-harness/sessions/services";
import { SessionForbidden, SessionRefused, canConfigureTypes } from "@agent-harness/sessions/services";
import type { OpsHost } from "./Context";

const MAX_COLLECT = 1000;

export function isOperator(host: Pick<OpsHost, "kernel">, caller: AiCaller): boolean {
  return canConfigureTypes(liveAccess(host.kernel.root), caller);
}

function requireOperator(host: Pick<OpsHost, "kernel">, caller: AiCaller): void {
  if (!isOperator(host, caller)) {
    throw new SessionForbidden("session_forbidden", "this action is for an operator of the host");
  }
}

export type AdminCollectFilesInput = { readonly caller: AiCaller;  readonly limit?: number };

export async function hostAdminCollectFiles(host: OpsHost, input: AdminCollectFilesInput): Promise<FileBlobReport> {
  requireOperator(host, input.caller);
  const limit = input.limit;
  if (limit !== undefined && (!Number.isInteger(limit) || limit < 1 || limit > MAX_COLLECT)) {
    throw new SessionRefused("invalid_input", `limit is 1 to ${MAX_COLLECT}`);
  }
  const report = await host.collectFiles(limit);
  if (report === null) {
    throw new SessionRefused(AiErrorCode.FilesNotConfigured, "this deployment keeps no files");
  }
  return report;
}

export type AdminDrainInput = { readonly caller: AiCaller };

export async function hostAdminDrain(host: OpsHost, input: AdminDrainInput): Promise<BackgroundDrain | null> {
  requireOperator(host, input.caller);
  return await host.drain();
}
