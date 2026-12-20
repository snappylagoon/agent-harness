import type { AiToolApprovalRequest, AiToolApprovalVerdict } from "@agent-harness/agent/tools/Serve";

import { CodexApprovalRequest, CodexDecision, CodexTool } from "./Protocol";

type Row = Record<string, unknown>;

function rowOf(value: unknown): Row {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Row) : {};
}

function text(value: unknown): string {
  return value === undefined || value === null ? "" : String(value);
}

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
