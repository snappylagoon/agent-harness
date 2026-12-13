import { ENDPOINT_KINDS, OPERATIONS, type OperationId } from "@agent-harness/core";
import { INHERIT_MODEL } from "../records/Settings";
import type { ExecutorSettings } from "../records/Settings";

/** The floor of the preset's decision entry: below it the chain goes on to chat. */
export const DECISION_PRESET_CONFIDENCE = 0.85;

/** The operations asked as small typed questions, the ones a cheap decision model can answer. */
export const DECISION_PRESET_OPERATIONS: readonly OperationId[] = [
  OPERATIONS["permission.check"].id,
  OPERATIONS["decisions.decide"].id,
  OPERATIONS["decisions.classify"].id,
  OPERATIONS["memory.resolve"].id,
];

/**
 * "Cheap decision model first, chat as fallback" for `operation`: a shadow decision entry on `model` (it runs and is recorded,
 * never decides until the person turns `shadow` off) and then the chat entry on the inherited model. Any other operation
 * gets an empty list. Pure: nothing is written; the shipped seeds stay chat-only.
 */
export function decisionPresetChain(operation: OperationId, model: string): readonly ExecutorSettings[] {
  if (!DECISION_PRESET_OPERATIONS.includes(operation)) {
    return [];
  }
  return [
    { endpoint: ENDPOINT_KINDS.Decision, model, min_confidence: DECISION_PRESET_CONFIDENCE, shadow: true },
    { endpoint: ENDPOINT_KINDS.Chat, model: INHERIT_MODEL },
  ];
}
