
import { AiOutputModality, produces, supportsStructuredOutput } from "../models/Capabilities";
import type { AiModelCapabilities } from "../models/Capabilities";

export const DecisionEligibilityKind = {
  Native: "native",
  Structured: "structured",
  Plain: "plain",
  None: "none",
} as const;
export type DecisionEligibilityKind = (typeof DecisionEligibilityKind)[keyof typeof DecisionEligibilityKind];

export type DecisionEligibility = { readonly kind: DecisionEligibilityKind; readonly reason: string };

export function decisionEligibility(capabilities: AiModelCapabilities): DecisionEligibility {
  if (produces(capabilities, AiOutputModality.Decisions)) {
    return { kind: DecisionEligibilityKind.Native, reason: "the model produces decisions" };
  }
  if (!produces(capabilities, AiOutputModality.Text)) {
    return { kind: DecisionEligibilityKind.None, reason: "the model produces no text, so it cannot answer a decision" };
  }
  if (supportsStructuredOutput(capabilities)) {
    return { kind: DecisionEligibilityKind.Structured, reason: "a text model with structured output: one schema-bound chat call" };
  }
  return { kind: DecisionEligibilityKind.Plain, reason: "a text model without structured output: a plain chat call read as JSON" };
}
