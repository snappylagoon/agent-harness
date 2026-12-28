import { missingCause } from "@agent-harness/agent/records/Cause";
import type { AiTurnCause } from "@agent-harness/agent/records/Cause";
import { count } from "@agent-harness/core/Tracing";
import { newId } from "@agent-harness/core/Authoring";
import { cutWithin } from "@agent-harness/core/Authoring";
import { SessionTurnState, newSessionTurn, sessionTurnStateTerminal } from "./records/Turn";
import type { SessionTurn } from "./records/Turn";


export const MAX_DETAIL_BYTES = 4096;
export const MAX_STRING = 500;
export const MAX_MESSAGE = 2000;
export const MISSING_METRIC = "turn_cause.missing";
const STRUCTURED = /^[A-Za-z0-9_.:/@+-]{1,128}$/;

export type Screen = (text: string) => string;

const DROP: unique symbol = Symbol("drop");

const encoder = new TextEncoder();

export function needsCause(turn: SessionTurn): boolean {
  return needsCauseAt(turn.state);
}

export function needsCauseAt(state: SessionTurnState): boolean {
  return sessionTurnStateTerminal(state) && state !== SessionTurnState.FinalAnswer;
}

function cut(text: string, limit: number): string {
  return cutWithin(text, limit);
}

function sizeOf(value: unknown): number {
  return encoder.encode(JSON.stringify(value) ?? "null").length;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) && !(value instanceof Date);
}

function clean(key: string, value: unknown, screen: Screen | null, dropped: string[]): unknown {
  if (value === null || value === undefined || typeof value === "boolean" || typeof value === "number") {
    return value ?? null;
  }
  if (typeof value === "string") {
    if (STRUCTURED.test(value)) {
      return value;
    }
    if (screen === null) {
      dropped.push(key);
      return DROP;
    }
    try {
      return cut(screen(value), MAX_STRING);
    } catch (error) {
      console.warn(`a cause's '${key}' could not be screened: it is dropped`, error);
      dropped.push(key);
      return DROP;
    }
  }
  if (Array.isArray(value)) {
    return value
      .slice(0, 50)
      .map((item) => clean(key, item, screen, dropped))
      .filter((item) => item !== DROP);
  }
  if (isRecord(value)) {
    const out: Record<string, unknown> = {};
    for (const [name, item] of Object.entries(value)) {
      const cleaned = clean(`${key}.${name}`, item, screen, dropped);
      if (cleaned !== DROP) {
        out[name] = cleaned;
      }
    }
    return out;
  }
  dropped.push(key);
  return DROP;
}

export function boundedDetail(
  detail: Readonly<Record<string, unknown>> | null | undefined,
  screen: Screen | null = null,
): Record<string, unknown> {
  if (detail === null || detail === undefined || Object.keys(detail).length === 0) {
    return {};
  }
  const dropped: string[] = [];
  const kept: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(detail)) {
    const cleaned = clean(key, value, screen, dropped);
    if (cleaned !== DROP) {
      kept[key] = cleaned;
    }
  }
  if (dropped.length > 0) {
    kept["dropped"] = [...dropped].sort().slice(0, 20);
  }
  while (Object.keys(kept).length > 0 && sizeOf(kept) > MAX_DETAIL_BYTES) {
    let largest: string | null = null;
    let largestSize = -1;
    for (const key of Object.keys(kept)) {
      if (key === "dropped" || key === "truncated") {
        continue;
      }
      const size = sizeOf(kept[key]);
      if (size > largestSize) {
        largest = key;
        largestSize = size;
      }
    }
    if (largest === null) {
      delete kept["dropped"];
      if (Object.keys(kept).length > 0 && sizeOf(kept) > MAX_DETAIL_BYTES) {
        delete kept["truncated"];
      }
      continue;
    }
    delete kept[largest];
    const previous = Array.isArray(kept["truncated"]) ? (kept["truncated"] as string[]) : [];
    kept["truncated"] = [...new Set([...previous, largest])].sort();
  }
  return kept;
}

export function redactedText(text: string, screen: Screen | null): string | null {
  if (screen === null) {
    return text;
  }
  try {
    return screen(text);
  } catch (error) {
    console.warn("the host's screen threw on derived text: it is not kept", error);
    return null;
  }
}

function put(turn: SessionTurn, cause: AiTurnCause): void {
  turn.causeCategory = cause.category;
  turn.causeCode = cause.code;
  turn.causeMessage = cause.message;
  turn.causeDetail = { ...cause.detail, source: cause.source, retryable: cause.retryable };
  turn.errorCode = cause.code;
  turn.errorMessage = cause.message;
}

function missing(turn: SessionTurn, where: string): void {
  console.error(`turn ${turn.id} ended ${turn.state} with no cause (at ${where}): labelled internal_error`);
  count(MISSING_METRIC, { where, state: turn.state });
  put(turn, missingCause(where));
}

export function writeCause(
  turn: SessionTurn,
  cause: AiTurnCause | null,
  options: { readonly where: string; readonly screen?: Screen | null },
): void {
  try {
    if (cause === null) {
      missing(turn, options.where);
      return;
    }
    const detail = boundedDetail(
      { ...cause.detail, source: cause.source, retryable: cause.retryable },
      options.screen ?? null,
    );
    turn.causeCategory = cause.category;
    turn.causeCode = cause.code;
    turn.causeMessage = cut(cause.message, MAX_MESSAGE);
    turn.causeDetail = detail;
    turn.errorCode = turn.causeCode;
    turn.errorMessage = turn.causeMessage;
  } catch (error) {
    console.warn(`turn ${turn.id}: its cause could not be written at ${options.where}`, error);
    try {
      put(turn, missingCause(options.where, { exception: error instanceof Error ? error.name : typeof error }));
    } catch (inner) {
      console.error(`turn ${turn.id}: not even the fill-in cause could be written`, inner);
    }
  }
}

export function fillMissingCause(turn: SessionTurn, options: { readonly where: string }): boolean {
  try {
    if (!needsCause(turn) || (turn.causeCode !== null && turn.causeCode !== "")) {
      return false;
    }
    missing(turn, options.where);
    return true;
  } catch (error) {
    console.error(`turn ${turn.id}: the missing cause could not be filled in`, error);
    return false;
  }
}

export function clearCause(turn: SessionTurn): void {
  turn.causeCategory = null;
  turn.causeCode = null;
  turn.causeMessage = null;
  turn.causeDetail = null;
}

export function causeColumns(cause: AiTurnCause, screen: Screen | null = null): Record<string, unknown> {
  const holder = newSessionTurn({
    sessionId: newId(),
    originTimelineId: newId(),
    depth: 1,
    state: SessionTurnState.Canceled,
  });
  writeCause(holder, cause, { where: "cause_columns", screen });
  return {
    causeCategory: holder.causeCategory,
    causeCode: holder.causeCode,
    causeMessage: holder.causeMessage,
    causeDetail: holder.causeDetail,
    errorCode: holder.errorCode,
    errorMessage: holder.errorMessage,
  };
}

export function causeOfRow(turn: SessionTurn): Record<string, unknown> | null {
  if (turn.causeCode === null || turn.causeCode === "") {
    return null;
  }
  return {
    category: turn.causeCategory,
    code: turn.causeCode,
    message: turn.causeMessage,
    detail: turn.causeDetail ?? {},
  };
}

export function logTurnEnd(turn: SessionTurn, options: { readonly runRef?: string | null } = {}): void {
  try {
    if (!needsCause(turn)) {
      return;
    }
    const fields: Record<string, string | null> = {
      category: turn.causeCategory,
      source: (turn.causeDetail?.["source"] as string | undefined) ?? null,
      state: turn.state,
      turn_id: turn.id,
      session_id: turn.sessionId,
      run_ref: options.runRef ?? turn.externalRef,
    };
    const code = turn.causeCode !== null && turn.causeCode !== "" ? turn.causeCode : "missing";
    const said = Object.entries(fields)
      .filter(([, value]) => value !== null)
      .map(([key, value]) => `${key}=${value}`)
      .join(" ");
    console.warn(`turn ended: cause=${code} ${said}`);
  } catch {
  }
}
