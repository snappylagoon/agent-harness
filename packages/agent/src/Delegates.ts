/** Compatibility entrypoint. New code uses AgentAssignments. */
import { AiErrorCode } from "@agent-harness/core";

/** Historical public constants keep their wire values; runtime output is canonical. */
export const DELEGATE_CAP_REACHED_CODE = AiErrorCode.DelegateCapReached;
export const DELEGATE_TREE_FULL_CODE = AiErrorCode.DelegateTreeFull;
export * from "./AgentAssignments";
export {
  AgentAssignmentRuntime as AiDelegateRuntime,
  AssignmentRefused as AiDelegateRefused,
  MAX_SUBAGENT_DEPTH as MAX_DELEGATION_DEPTH,
  assignmentSchemaOf as delegateSchemaOf,
  assignmentOutcomeOf as delegateOutcomeOf,
  checkAssignments as checkDelegates,
  subagentDepthOf as delegationDepthOf,
} from "./AgentAssignments";
export type {
  AgentAssignment as AiDelegate,
  AgentAssignmentHost as AiDelegateHost,
  AgentRun as AiDelegateRun,
  LegacyAssignmentRunner as IAiDelegateRunner,
} from "./AgentAssignments";

export type AiDelegateFinish = Omit<import("./AgentAssignments").AssignmentFinish, "assignment">;
