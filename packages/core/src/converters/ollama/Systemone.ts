
import { zDecisionsResult } from "@agent-harness/openrouter";
import type { DecisionsRequest, DecisionsResult } from "@agent-harness/openrouter";

import { ollamaErrorDetail } from "./Errors";

export const SYSTEMONE_PATH = "/v1/systemone";

export function systemoneBody(request: DecisionsRequest): Record<string, unknown> {
  return { model: request.model, state: request.state, questions: request.questions };
}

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
