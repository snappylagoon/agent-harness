/**
 * The Ollama `/v1/systemone` wire: a decision call (`DecisionsRequest`) in, a `DecisionsResult` out. Pure: no I/O, no clock.
 *
 * The local server and Ollama cloud take the same path and body; the cloud differs only by base URL and bearer credential, which
 * the binding carries. An Ollama that does not have the endpoint answers 404 with a plain-text body (or 405 or 501): that is
 * `unsupported`, not a failure of the call, so the cascade moves to its next executor. A 404 that names a model is a model that
 * is not pulled, and goes through `ollamaErrorMap`.
 */

import { zDecisionsResult } from "@agent-harness/openrouter";
import type { DecisionsRequest, DecisionsResult } from "@agent-harness/openrouter";

import { ollamaErrorDetail } from "./Errors";

/** The path of a decision call, on the server's base URL. */
export const SYSTEMONE_PATH = "/v1/systemone";

/** The body Ollama takes: the model, the state and the questions. Routing, tracing and asset fields are OpenRouter's, not Ollama's. */
export function systemoneBody(request: DecisionsRequest): Record<string, unknown> {
  return { model: request.model, state: request.state, questions: request.questions };
}

/** Whether a failed answer says the server has no such endpoint (as opposed to no such model). */
export function isUnknownEndpoint(status: number, text: string): boolean {
  if (status === 405 || status === 501) {
    return true;
  }
  if (status !== 404) {
    return false;
  }
  const detail = ollamaErrorDetail(text).toLowerCase();
  return !(detail.includes("model") && detail.includes("not found"));
}

export type SystemoneReading = { readonly ok: true; readonly value: DecisionsResult } | { readonly ok: false; readonly reason: string };

/** The answer body checked against the generated schema: a body that is not JSON or not that shape is a reason, never a default. */
export function readSystemone(text: string): SystemoneReading {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    return { ok: false, reason: `not JSON: ${error instanceof Error ? error.message : String(error)}` };
  }
  const checked = zDecisionsResult.safeParse(parsed);
  return checked.success ? { ok: true, value: checked.data } : { ok: false, reason: checked.error.message.slice(0, 300) };
}
