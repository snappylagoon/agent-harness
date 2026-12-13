import { missingCause } from "@agent-harness/agent/records/Cause";
import type { AiTurnCause } from "@agent-harness/agent/records/Cause";
import { count } from "@agent-harness/core/Tracing";
import { newId } from "@agent-harness/core/Ids";
import { cutWithin } from "@agent-harness/core/Truncate";
import { SessionTurnState, newSessionTurn, sessionTurnStateTerminal } from "./records/Turn";
import type { SessionTurn } from "./records/Turn";

/**
 * A turn's cause, on its row: why a turn that did not complete did not (specs/explicit-failure-causes, FR4 and FR5).
 *
 * Every terminal write of a turn writes the four columns, `causeCategory`, `causeCode`, `causeMessage`, `causeDetail`, and
 * `errorCode` / `errorMessage` from them (dual-written until nothing reads the old pair). Nothing here can fail a turn,
 * because labelling a failure must never become a new way for a turn to fail or stall:
 *
 * - **`writeCause`** puts a cause on the row; its `source` and `retryable` go in the detail (the row has four columns). If
 *   anything in it throws (screening, bounding), the row gets `internal_error` with `detail.missing_cause` instead, and the
 *   turn ends as it would have.
 * - **`fillMissingCause`** is the repository's safety net (`SqlSessionTurnRepository.save`): a turn saved in a terminal
 *   state other than `final_answer` with no cause is given `internal_error` + `detail.missing_cause`, logged and counted
 *   (`turn_cause.missing`). There is no database constraint: a constraint would turn a labelling bug into a turn that
 *   cannot reach its end, which is a stuck session.
 * - **`boundedDetail`** keeps `causeDetail` under 4 KB: long strings are cut and marked (`…[truncated]`), and free text
 *   goes through the host's screen (`SessionEnv.screen`) when it has one. Where it has none, only the structured fields
 *   are kept (numbers, booleans, and strings that read as a code or a status: `ThrottlingException`, `at_capacity`); the
 *   free text is dropped and its keys listed in `detail.dropped`. An oversized or unscreenable detail is trimmed, never
 *   refused.
 * - **`logTurnEnd`** writes one line per non-completed turn, `turn ended: cause=<code> category=... source=... state=...
 *   turn_id=... session_id=... run_ref=...` (logfmt, for Loki's `| logfmt`). Best effort.
 *
 * The detail's size is measured on the compact JSON (the Python measured it with spaces after separators): the 4 KB bound
 * is a ceiling, not a contract.
 */

/** `causeDetail`, as JSON. */
export const MAX_DETAIL_BYTES = 4096;
/** One string of it, once screened. */
export const MAX_STRING = 500;
/** `causeMessage` / `errorMessage`. */
export const MAX_MESSAGE = 2000;
export const MISSING_METRIC = "turn_cause.missing";
// a string that reads as a code, a status, an id or a name, not as prose: kept with no screen
const STRUCTURED = /^[A-Za-z0-9_.:/@+-]{1,128}$/;

export type Screen = (text: string) => string;

const DROP: unique symbol = Symbol("drop");

const encoder = new TextEncoder();

/** A turn that ended without completing: every one carries a cause. */
export function needsCause(turn: SessionTurn): boolean {
  return needsCauseAt(turn.state);
}

/** Whether a turn that ends in `state` must say why: every end but `final_answer`. */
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
    // no screen here: free text is not kept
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

/**
 * `detail`, made safe to store: structured values kept, free text screened (or dropped with no screen), long strings cut
 * and marked, and the whole under `MAX_DETAIL_BYTES` (the largest values go first). Never throws.
 */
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
  // the largest value goes first, until it fits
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
      // nothing but the markers is left: they go too, or the loop would not end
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

/**
 * Derived text (a turn summary) as it is stored: WHOLE. The source messages are stored whole and unscreened, so a summary of
 * them adds no exposure. With no screen the text is kept unchanged; with one it is redacted in full (the screen only
 * rewrites, it never cuts, and no truncation marker is added). A screen that throws is the one case where the text is not
 * kept (null): a screen is a configured safety wish, so a failure of it fails closed, unlike the absence of a screen, which
 * is no wish at all. `MAX_STRING` and `boundedDetail` do not apply: they bound failure details, which can hold tool output.
 */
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

/**
 * Put `cause` on the turn's row, bounded and screened, with `errorCode` / `errorMessage` from it. A missing cause, or one
 * that cannot be written, becomes `internal_error` with `detail.missing_cause = where`. Never throws.
 */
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
    // the label is lost; the turn's end is not
    console.warn(`turn ${turn.id}: its cause could not be written at ${options.where}`, error);
    try {
      put(turn, missingCause(options.where, { exception: error instanceof Error ? error.name : typeof error }));
    } catch (inner) {
      console.error(`turn ${turn.id}: not even the fill-in cause could be written`, inner);
    }
  }
}

/**
 * The repository's net: a terminal non-completed turn with no cause gets `internal_error` + `detail.missing_cause`, logged
 * and counted. Whether it had to. Never throws.
 */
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

/** A turn that completed, or waits again: no cause (a resumed turn that failed before, then completed, says none). */
export function clearCause(turn: SessionTurn): void {
  turn.causeCategory = null;
  turn.causeCode = null;
  turn.causeMessage = null;
  turn.causeDetail = null;
}

/**
 * The columns `writeCause` sets, for an atomic update that writes them with the state (a pending turn's cancel). Never
 * throws: a cause that cannot be written becomes the fill-in.
 */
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

/** The cause the row holds, as `turn.persisted` and the feed carry it; null for a turn without one. */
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

/**
 * One line for a turn that did not complete, so the causes can be counted: logfmt in the message (the services log plain
 * text, which Loki parses with `| logfmt`). Never throws.
 */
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
    // a log line is never why a turn fails
  }
}
