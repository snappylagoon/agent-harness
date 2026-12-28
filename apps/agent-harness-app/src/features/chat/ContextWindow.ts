import type { QueryClient } from "@tanstack/react-query";
import type { MethodResult } from "@agent-harness/client-sdk";
import { FeedKind } from "../../feed/Kinds";
import type { FeedLine } from "../../feed/Reducer";
import { asDict } from "../../lib/Json";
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

type Measurement = MethodResult<"sessions.context.measure">;

/** Only apply an absolute reading to a known active turn and thread. Settings,
 * gaps and new threads require the journal's model and identity checks. */
export function liveContext(current: Measurement | undefined, turnId: string, event: FeedLine["e"]): Measurement | null {
  if (!current?.runtime || current.turnId !== turnId || !current.harnessSessionId ||
      current.harnessSessionId !== event["harnessSessionId"] || event.kind !== FeedKind.runtimeUpdated) return null;
  const update = asDict(event["update"]);
  const used = update.kind === "usage" ? update.used : update.kind === "compacted" ? update.after : null;
  if (typeof used !== "number" || !Number.isSafeInteger(used) || used < 0) return null;
  const windowTokens = typeof update.window === "number" && Number.isSafeInteger(update.window) && update.window > 0
    ? update.window : current.windowTokens;
  return { ...current, totalTokens: used, reported: true, windowTokens,
    runtime: { status: "reported", reasoning: current.runtime.reasoning } };
}

/** The composer uses the resolved timeline while inspector and session routes
 * may use the active-timeline alias. Keep both cache entries in sync. */
export function syncLiveContext(queries: QueryClient, sessionId: string, turnId: string, event: FeedLine["e"]): void {
  const scope = { queryKey: ["sessions", "context", sessionId] };
  for (const [queryKey, current] of queries.getQueriesData<Measurement>(scope)) {
    const reading = liveContext(current, turnId, event);
    if (reading) {
      // Cancel the older request before its response can replace this frame.
      void queries.cancelQueries({ queryKey, exact: true });
      queries.setQueryData(queryKey, reading);
    } else {
      void queries.invalidateQueries({ queryKey, exact: true });
    }
  }
}
