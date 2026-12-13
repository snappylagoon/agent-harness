/**
 * Admin (operator actions on the host as a whole): `collectFiles` and `drain` take no tenant, so a tenant admin is not enough.
 *
 * `isOperator` reads the same decision as `canConfigureTypes` (the policy's own answer, else "sees every session of every tenant"):
 * a type is shared by every tenant, and so is the work these two do. A host that later has a role of its own replaces this one function.
 */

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

export type AdminCollectFilesInput = { readonly caller: AiCaller; /** Blobs a pass takes: 1 to 1000, 100 when left out. */ readonly limit?: number };

/** Delete the blobs no live file references, once, now. `files_not_configured` with no file store. */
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

/** Extract and embed what is queued, once, now. Null when the host has neither an embedding nor extractors. */
export async function hostAdminDrain(host: OpsHost, input: AdminDrainInput): Promise<BackgroundDrain | null> {
  requireOperator(host, input.caller);
  return await host.drain();
}
