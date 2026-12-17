import type { AiToolApprovalRequest, AiToolApprovalVerdict } from "@agent-harness/agent/tools/Serve";

import { CodexApprovalRequest, CodexDecision, CodexTool } from "./Protocol";

type Row = Record<string, unknown>;

function rowOf(value: unknown): Row {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Row) : {};
}

function text(value: unknown): string {
  return value === undefined || value === null ? "" : String(value);
}

/**
 * What a server's approval request asks, in the terms `AiCliHost.approve` takes: the tool (`shell`, `apply_patch`,
 * `permissions`), the exact input the person is shown, and the item id as the call's id.
 */
export function approvalRequestOf(method: CodexApprovalRequest, params: unknown): AiToolApprovalRequest {
  const p = rowOf(params);
  const toolUseId = text(p.itemId);
  switch (method) {
    case CodexApprovalRequest.CommandExecution:
      return { toolName: CodexTool.Shell, input: { command: text(p.command), ...(p.cwd ? { cwd: text(p.cwd) } : {}) }, toolUseId };
    case CodexApprovalRequest.FileChange:
      return { toolName: CodexTool.ApplyPatch, input: { reason: text(p.reason), ...(p.grantRoot ? { grantRoot: text(p.grantRoot) } : {}) }, toolUseId };
    case CodexApprovalRequest.Permissions:
      return { toolName: CodexTool.Permissions, input: { permissions: rowOf(p.permissions), reason: text(p.reason) }, toolUseId };
  }
}

/**
 * The reply to the request, from the host's verdict:
 *
 * | request | allowed | refused | turn canceled |
 * |---|---|---|---|
 * | command, file change | `{ decision: "accept" }` (`acceptForSession`: never, the host decides each call) | `decline` | `cancel` |
 * | permissions | `{ permissions: <as asked>, scope: "turn" }` | `{ permissions: {} }` | `{ permissions: {} }` |
 */
export function approvalReplyOf(
  method: CodexApprovalRequest,
  params: unknown,
  verdict: AiToolApprovalVerdict,
  canceled: boolean,
): Record<string, unknown> {
  if (method === CodexApprovalRequest.Permissions) {
    return verdict.allow && !canceled ? { permissions: rowOf(rowOf(params).permissions), scope: "turn" } : { permissions: {} };
  }
  if (canceled) return { decision: CodexDecision.Cancel };
  return { decision: verdict.allow ? CodexDecision.Accept : CodexDecision.Decline };
}
