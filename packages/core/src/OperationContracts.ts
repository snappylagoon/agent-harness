/**
 * Browser-safe contracts for the operation catalogue and operation run states.
 * They re-export the single definitions of the operations leaves so browser
 * code shares the same identities without loading the core root or backend.
 */
export { ASPECTS, ASPECT_IDS, ENDPOINT_KINDS, ENDPOINT_KIND_LIST, IMPLEMENTED_ENDPOINTS, OPERATIONS, OPERATION_IDS, isOperationId, operationPromptId } from "./operations/Names";
export { OperationAttemptStatus, OperationDecidedBy, OperationRunStatus, OperationSkipReason, OperationTrigger } from "./operations/Run";
