import { ENDPOINT_KINDS, OPERATIONS, type OperationId } from "@agent-harness/core";
import { INHERIT_MODEL } from "../records/Settings";
import type { ExecutorSettings } from "../records/Settings";

export const DECISION_PRESET_CONFIDENCE = 0.85;

export const DECISION_PRESET_OPERATIONS: readonly OperationId[] = [
  OPERATIONS["permission.check"].id,
  OPERATIONS["decisions.decide"].id,
  OPERATIONS["decisions.classify"].id,
  OPERATIONS["memory.resolve"].id,
];

export function decisionPresetChain(operation: OperationId, model: string): readonly ExecutorSettings[] {
  if (!DECISION_PRESET_OPERATIONS.includes(operation)) {
    return [];
  }
  return [
    { endpoint: ENDPOINT_KINDS.Decision, model, min_confidence: DECISION_PRESET_CONFIDENCE, shadow: true },
    { endpoint: ENDPOINT_KINDS.Chat, model: INHERIT_MODEL },
  ];
}
