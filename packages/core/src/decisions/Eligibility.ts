/**
 * Which way a model can serve a decision call: its own `decisions` output (`native`), a chat call with a JSON schema
 * (`structured`), a plain chat call read by the tolerant reader (`plain`), or not at all (`none`: no text output). Every text
 * model is eligible; `plain` is the floor.
 */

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

/** How a model with `capabilities` serves a decision call, and why. */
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
