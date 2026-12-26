/** Compatibility entrypoint. New code uses AgentAssignments. */
export * from "./AgentAssignments";
export {
  AgentAssignmentRuntime as AiDelegateRuntime,
  AssignmentRefused as AiDelegateRefused,
  MAX_SUBAGENT_DEPTH as MAX_DELEGATION_DEPTH,
  SUBAGENT_CAP_REACHED_CODE as DELEGATE_CAP_REACHED_CODE,
  SUBAGENT_TREE_FULL_CODE as DELEGATE_TREE_FULL_CODE,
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
