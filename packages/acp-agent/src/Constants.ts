import {
  AcpPermissionOptionKind,
  AcpPermissionOutcome,
  AcpToolKind,
  type AcpPermissionOption,
  type AcpRequestPermissionOutcome,
  type AcpSessionModeState,
} from "@agent-harness/acp";
import { BuiltinTool, AiPermissionMode } from "@agent-harness/agent";
import { AiApprovalDuration } from "@agent-harness/core";


export const AcpModeId = AiPermissionMode;
export type AcpModeId = (typeof AcpModeId)[keyof typeof AcpModeId];

const MODE_TEXT: Readonly<Record<AcpModeId, { readonly name: string; readonly description: string }>> = {
  [AcpModeId.Manual]: { name: "Manual", description: "Ask before each tool call the rules do not allow." },
  [AcpModeId.Auto]: { name: "Auto", description: "A classifier decides the asks; the rest follow the rules." },
  [AcpModeId.Bypass]: { name: "Bypass permissions", description: "Run without asking (deny rules still hold)." },
  [AcpModeId.Autonomous]: { name: "Autonomous", description: "Nobody is asked; ask rules are ignored (deny rules still hold)." },
};

export const ACP_MODE_IDS: readonly AcpModeId[] = [AcpModeId.Manual, AcpModeId.Auto, AcpModeId.Bypass, AcpModeId.Autonomous];

export const isAcpModeId = (value: unknown): value is AcpModeId => typeof value === "string" && (ACP_MODE_IDS as readonly string[]).includes(value);

export function acpModeState(currentModeId: AcpModeId): AcpSessionModeState {
  return { currentModeId, availableModes: ACP_MODE_IDS.map((id) => ({ id, ...MODE_TEXT[id] })) };
}

export const AcpCommandPrefix = { Command: "cmd:", Prompt: "prompt:", Skill: "skill:" } as const;

export const AghaDeltaKind = { Text: "text", Reasoning: "reasoning" } as const;

const TOOL_KINDS: Readonly<Record<string, AcpToolKind>> = {
  [BuiltinTool.FileRead]: AcpToolKind.Read,
  [BuiltinTool.FileWrite]: AcpToolKind.Edit,
  [BuiltinTool.MoveFile]: AcpToolKind.Move,
  [BuiltinTool.Bash]: AcpToolKind.Execute,
  [BuiltinTool.TerminalRun]: AcpToolKind.Execute,
  [BuiltinTool.Grep]: AcpToolKind.Search,
  [BuiltinTool.Glob]: AcpToolKind.Search,
  [BuiltinTool.HttpGet]: AcpToolKind.Fetch,
};

export function acpToolKindOf(toolName: string): AcpToolKind {
  return Object.hasOwn(TOOL_KINDS, toolName) ? TOOL_KINDS[toolName]! : AcpToolKind.Other;
}

export type PermissionAnswer = { readonly approved: boolean; readonly duration: AiApprovalDuration };

export const PERMISSION_ANSWERS: Readonly<Record<AcpPermissionOptionKind, PermissionAnswer>> = {
  [AcpPermissionOptionKind.AllowOnce]: { approved: true, duration: AiApprovalDuration.Once },
  [AcpPermissionOptionKind.AllowAlways]: { approved: true, duration: AiApprovalDuration.Session },
  [AcpPermissionOptionKind.RejectOnce]: { approved: false, duration: AiApprovalDuration.Once },
  [AcpPermissionOptionKind.RejectAlways]: { approved: false, duration: AiApprovalDuration.Session },
};

export const PERMISSION_OPTIONS: readonly AcpPermissionOption[] = [
  { optionId: AcpPermissionOptionKind.AllowOnce, name: "Allow once", kind: AcpPermissionOptionKind.AllowOnce },
  { optionId: AcpPermissionOptionKind.AllowAlways, name: "Allow always", kind: AcpPermissionOptionKind.AllowAlways },
  { optionId: AcpPermissionOptionKind.RejectOnce, name: "Reject", kind: AcpPermissionOptionKind.RejectOnce },
  { optionId: AcpPermissionOptionKind.RejectAlways, name: "Reject always", kind: AcpPermissionOptionKind.RejectAlways },
];

export function permissionAnswerOf(outcome: AcpRequestPermissionOutcome): PermissionAnswer {
  if (outcome.outcome === AcpPermissionOutcome.Selected && Object.hasOwn(PERMISSION_ANSWERS, outcome.optionId)) {
    return PERMISSION_ANSWERS[outcome.optionId as AcpPermissionOptionKind];
  }
  return { approved: false, duration: AiApprovalDuration.Once };
}

export { ACP_DEPTH_ENV, ACP_MAX_DEPTH } from "@agent-harness/acp";

export const ACP_AUTH_METHOD_ID = "agha_profile";

export const AcpExitCode = { Ok: 0, DepthRefused: 1 } as const;
export type AcpExitCode = (typeof AcpExitCode)[keyof typeof AcpExitCode];

export const AcpMcpTransport = {
  Stdio: "stdio",
  Http: "http",
  Sse: "sse",
} as const;
