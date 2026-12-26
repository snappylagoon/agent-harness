import { contextWindowOf } from "./Adapter";
import { harnessLimits } from "../models/Limits";
import type { HarnessLimitMetadata } from "../models/Limits";
import { INHERIT_HARNESS } from "../sessions/HarnessChoices";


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
 * The published input ceiling for a harness model: its prompt limit, else its context window.
 * This is a model limit, not a harness compaction budget. Null when the model publishes neither limit.
 */
export function harnessContextWindowOf(model: HarnessWindowModel | undefined): number | null {
  if (model === undefined) return null;
  const limits = harnessLimits(model.id, model.limits);
  const input = limits.maxPromptTokens ?? limits.contextTokens;
  return typeof input === "number" && Number.isSafeInteger(input) && input > 0 ? input : null;
}

export type RuntimeWindowMeasure = {
  readonly source?: string | null;
  readonly windowTokens?: number | null;
  readonly route?: string | null;
  readonly harnessSessionId?: string | null;
};

/**
 * The context window a running harness reported with its latest request. Provider measurements must match the
 * selected route. When a native harness measurement has no provider route, its nonempty harness session id is the
 * identity, and the host only returns it while the last request is still current for the session's model.
 */
export function runtimeContextWindowOf(measure: RuntimeWindowMeasure | null | undefined, route: string): number | null {
  if (measure === null || measure === undefined || measure.source !== "last_request") return null;
  const window = measure.windowTokens;
  if (typeof window !== "number" || !Number.isSafeInteger(window) || window <= 0) return null;
  const sameProviderRoute = route !== "" && measure.route === route;
  const nativeHarness = measure.route == null && typeof measure.harnessSessionId === "string" && measure.harnessSessionId !== "";
  if (!sameProviderRoute && !nativeHarness) return null;
  return window;
}

/** The window the meter shows: a current runtime window when one is known, else the published model limit. */
export function shownContextWindow(measure: RuntimeWindowMeasure | null | undefined, fallback: number | null, route: string): number | null {
  return runtimeContextWindowOf(measure, route) ?? fallback;
}

/** The window shown by the context meter and session usage: provider model window, or the harness model input limit. */
export function contextWindowOfSession(input: {
  readonly model: string;
  readonly harness: string;
  readonly offering: { readonly capabilities: Readonly<Record<string, unknown>> } | undefined;
  readonly harnessModels: readonly HarnessWindowList[] | undefined;
}): number | null {
  if (input.harness === INHERIT_HARNESS) return contextWindowOf(input.offering);
  return harnessContextWindowOf(harnessModelFor(input.harnessModels ?? [], input.harness, input.model));
}
