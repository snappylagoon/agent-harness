import { useSyncExternalStore } from "react";

import { readPluginState, writePluginState } from "../../lib/PluginState";
import { INHERIT_HARNESS } from "../sessions/HarnessChoices";
import type { ModelChoice } from "./Settings";
import { NO_CHOICE } from "./Settings";

export interface NewSessionModelPrefs {
  readonly useDefaultModel: boolean;
  readonly defaultModel: string;
  readonly lastHarness: string;
  readonly lastModel: string;
  readonly lastReasoning: string;
}

export const DEFAULT_NEW_SESSION_MODEL_PREFS: NewSessionModelPrefs = {
  useDefaultModel: false,
  defaultModel: "",
  lastHarness: INHERIT_HARNESS,
  lastModel: "",
  lastReasoning: "",
};

const OWNER = "app";
export const NEW_SESSION_MODEL_KEY = "sessions.newModel";

const asString = (value: unknown, fallback = ""): string => (typeof value === "string" ? value : fallback);

export function parseNewSessionModelPrefs(stored: unknown): NewSessionModelPrefs {
  if (typeof stored !== "object" || stored === null || Array.isArray(stored)) {
    return DEFAULT_NEW_SESSION_MODEL_PREFS;
  }
  const record = stored as Record<string, unknown>;
  return {
    useDefaultModel: typeof record.useDefaultModel === "boolean" ? record.useDefaultModel : DEFAULT_NEW_SESSION_MODEL_PREFS.useDefaultModel,
    defaultModel: asString(record.defaultModel),
    lastHarness: asString(record.lastHarness, INHERIT_HARNESS),
    lastModel: asString(record.lastModel),
    lastReasoning: asString(record.lastReasoning),
  };
}

export function readNewSessionModelPrefs(): NewSessionModelPrefs {
  return parseNewSessionModelPrefs(readPluginState<unknown>(OWNER, NEW_SESSION_MODEL_KEY));
}

const listeners = new Set<() => void>();

function notify(): void {
  listeners.forEach((listener) => listener());
}

export function setNewSessionModelPrefs(change: Partial<NewSessionModelPrefs>): NewSessionModelPrefs {
  const next = parseNewSessionModelPrefs({ ...readNewSessionModelPrefs(), ...change });
  writePluginState(OWNER, NEW_SESSION_MODEL_KEY, next);
  notify();
  return next;
}

export function rememberComposerChoice(choice: ModelChoice): void {
  setNewSessionModelPrefs({ lastModel: choice.model, lastReasoning: choice.reasoning });
}

export function rememberComposerHarness(harness: string, choice?: ModelChoice): void {
  setNewSessionModelPrefs({
    lastHarness: harness,
    ...(choice === undefined ? {} : { lastModel: choice.model, lastReasoning: choice.reasoning }),
  });
}

export function initialNewSessionDraft(prefs: NewSessionModelPrefs = readNewSessionModelPrefs()): { readonly choice: ModelChoice; readonly harness: string } {
  if (prefs.useDefaultModel) {
    return {
      choice: prefs.defaultModel === "" ? NO_CHOICE : { model: prefs.defaultModel, reasoning: "" },
      harness: INHERIT_HARNESS,
    };
  }
  return {
    choice: { model: prefs.lastModel, reasoning: prefs.lastReasoning },
    harness: prefs.lastHarness,
  };
}

let cachedRaw = "";
let cachedSnapshot: NewSessionModelPrefs = DEFAULT_NEW_SESSION_MODEL_PREFS;

function snapshot(): NewSessionModelPrefs {
  const prefs = readNewSessionModelPrefs();
  const raw = JSON.stringify(prefs);
  if (raw !== cachedRaw) {
    cachedRaw = raw;
    cachedSnapshot = prefs;
  }
  return cachedSnapshot;
}

export function useNewSessionModelPrefs(): NewSessionModelPrefs {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    snapshot,
    snapshot,
  );
}