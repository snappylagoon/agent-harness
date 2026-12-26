/** Compatibility exports for clients using the former work-state names. */
export {
  AssignmentState as DelegateState,
  AssignmentStateCause as DelegateStateCause,
  assignmentState as delegateState,
  STALE_LIMIT_SECONDS,
  WireTurnState,
} from "./AssignmentState";
export type {
  AssignmentMoment as DelegateMoment,
  AssignmentStateInput as DelegateStateInput,
  AssignmentStateResult as DelegateStateResult,
} from "./AssignmentState";
