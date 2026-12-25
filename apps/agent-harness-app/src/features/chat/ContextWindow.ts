import { contextWindowOf } from "./Adapter";
import { harnessLimits } from "../models/Limits";
import type { HarnessLimitMetadata } from "../models/Limits";
import { INHERIT_HARNESS } from "../sessions/HarnessChoices";

/** By default a harness session may fill half of its model's input ceiling. */
export const HARNESS_CONTEXT_SHARE = 0.5;
/** Never show or allow less than 4k tokens for a harness model. */
export const HARNESS_CONTEXT_MIN_TOKENS = 4096;

export type HarnessWindowModel = {
  readonly id: string;
  readonly isDefault: boolean;
  readonly limits?: HarnessLimitMetadata;
};

export type HarnessWindowList = {
  readonly harnessId: string;
  readonly models: readonly HarnessWindowModel[];
};

/** The listed model of a harness: the named one, or the harness default when the session names none. */
export function harnessModelFor(lists: readonly HarnessWindowList[], harness: string, modelId: string): HarnessWindowModel | undefined {
  const row = lists.find((one) => one.harnessId === harness);
  if (row === undefined) return undefined;
  const named = row.models.find((one) => one.id === modelId);
  if (named !== undefined) return named;
  return modelId === "" ? row.models.find((one) => one.isDefault) ?? row.models[0] : undefined;
}

/**
 * The effective budget of a harness model: half its input ceiling (the prompt limit, else the context window),
 * with a minimum of 4k tokens. Null when the model publishes neither limit.
 */
export function harnessContextWindowOf(model: HarnessWindowModel | undefined): number | null {
  if (model === undefined) return null;
  const limits = harnessLimits(model.id, model.limits);
  const input = limits.maxPromptTokens ?? limits.contextTokens;
  if (typeof input !== "number" || !Number.isSafeInteger(input) || input <= 0) return null;
  return Math.max(HARNESS_CONTEXT_MIN_TOKENS, Math.floor(input * HARNESS_CONTEXT_SHARE));
}

export type RuntimeWindowMeasure = {
  readonly source?: string | null;
  readonly windowTokens?: number | null;
  readonly route?: string | null;
};

/**
 * The context window a running harness reported with its latest request: only when the measurement is the current
 * last request and it ran on the model route the session selects now.
 */
export function runtimeContextWindowOf(measure: RuntimeWindowMeasure | null | undefined, route: string): number | null {
  if (measure === null || measure === undefined || measure.source !== "last_request") return null;
  const window = measure.windowTokens;
  if (typeof window !== "number" || !Number.isSafeInteger(window) || window <= 0) return null;
  if (route === "" || measure.route !== route) return null;
  return window;
}

/** The window the meter shows: the matching runtime window when there is one, else the catalogue budget. */
export function shownContextWindow(measure: RuntimeWindowMeasure | null | undefined, fallback: number | null, route: string): number | null {
  return runtimeContextWindowOf(measure, route) ?? fallback;
}

/** The window shown by the context meter and session usage: provider model window, or the harness model budget. */
export function contextWindowOfSession(input: {
  readonly model: string;
  readonly harness: string;
  readonly offering: { readonly capabilities: Readonly<Record<string, unknown>> } | undefined;
  readonly harnessModels: readonly HarnessWindowList[] | undefined;
}): number | null {
  if (input.harness === INHERIT_HARNESS) return contextWindowOf(input.offering);
  return harnessContextWindowOf(harnessModelFor(input.harnessModels ?? [], input.harness, input.model));
}
