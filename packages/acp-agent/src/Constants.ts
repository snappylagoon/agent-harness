import {
  AcpPermissionOptionKind,
  AcpPermissionOutcome,
  AcpToolKind,
  type AcpPermissionOption,
  type AcpRequestPermissionOutcome,
} from "@agent-harness/acp";
import { BuiltinTool } from "@agent-harness/agent/tools/BuiltinNames";
import { AiPermissionMode } from "@agent-harness/agent/tools/Permissions";
import { AiApprovalDuration } from "@agent-harness/core/ask/index";

/**
 * The agha side of the ACP adapter: the one home of the strings that map agha to ACP. Every ACP wire string
 * (update kinds, stop reasons, tool kinds, statuses) is imported from `@agent-harness/acp`, never written again.
 */

/** The session modes advertised in `session/new`: the agha permission modes, one to one (`session/set_mode` carries the id). */
export const AcpModeId = AiPermissionMode;
export type AcpModeId = (typeof AcpModeId)[keyof typeof AcpModeId];

/** The kinds of a streamed delta (`AiDeltaSchema` in core) that the adapter shows. */
export const AghaDeltaKind = { Text: "text", Reasoning: "reasoning" } as const;

/** The agha tool name to ACP tool kind table. A name that is not here is `other`. */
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

/** What an option means for `approvals.answer` (`approved`, `duration`). The option id is the ACP kind's own text. */
export type PermissionAnswer = { readonly approved: boolean; readonly duration: AiApprovalDuration };

export const PERMISSION_ANSWERS: Readonly<Record<AcpPermissionOptionKind, PermissionAnswer>> = {
  [AcpPermissionOptionKind.AllowOnce]: { approved: true, duration: AiApprovalDuration.Once },
  [AcpPermissionOptionKind.AllowAlways]: { approved: true, duration: AiApprovalDuration.Session },
  [AcpPermissionOptionKind.RejectOnce]: { approved: false, duration: AiApprovalDuration.Once },
  [AcpPermissionOptionKind.RejectAlways]: { approved: false, duration: AiApprovalDuration.Session },
};

/** The four options every `session/request_permission` offers; the option id equals its kind. */
export const PERMISSION_OPTIONS: readonly AcpPermissionOption[] = [
  { optionId: AcpPermissionOptionKind.AllowOnce, name: "Allow once", kind: AcpPermissionOptionKind.AllowOnce },
  { optionId: AcpPermissionOptionKind.AllowAlways, name: "Allow always", kind: AcpPermissionOptionKind.AllowAlways },
  { optionId: AcpPermissionOptionKind.RejectOnce, name: "Reject", kind: AcpPermissionOptionKind.RejectOnce },
  { optionId: AcpPermissionOptionKind.RejectAlways, name: "Reject always", kind: AcpPermissionOptionKind.RejectAlways },
];

/** The `approvals.answer` fields for a client's outcome. A cancelled outcome or an unknown option id is a refusal, once. */
export function permissionAnswerOf(outcome: AcpRequestPermissionOutcome): PermissionAnswer {
  if (outcome.outcome === AcpPermissionOutcome.Selected && Object.hasOwn(PERMISSION_ANSWERS, outcome.optionId)) {
    return PERMISSION_ANSWERS[outcome.optionId as AcpPermissionOptionKind];
  }
  return { approved: false, duration: AiApprovalDuration.Once };
}

/** The environment variable that counts how many `agha acp` processes sit above this one (a loop guard: agha as a harness that starts agha). */
export const ACP_DEPTH_ENV = "AGHA_ACP_DEPTH";

/** `agha acp` refuses to start when the depth in the environment is above this. */
export const ACP_MAX_DEPTH = 2;

/** The one auth method `initialize` lists: the connection (`--local`, or `--url` with the profile's token) is resolved by the CLI before the host starts. */
export const ACP_AUTH_METHOD_ID = "agha_profile";

/** The process exit codes of `runAcpAgent`. */
export const AcpExitCode = { Ok: 0, DepthRefused: 1 } as const;
export type AcpExitCode = (typeof AcpExitCode)[keyof typeof AcpExitCode];
