// The pure part of the session types editor: reading and writing one setting of a type's sparse `config` by its path, and the limits
// (`agent.budget.*`) as the person sees them: a default, "No limit", or a number. The editor keeps the whole document as it is stored, so a
// key the form does not know about survives an edit; the "Advanced (JSON)" box shows and edits the same document.

import { effortLabel } from "../chat/Models";

export type Dict = Record<string, unknown>;

const isDict = (value: unknown): value is Dict => typeof value === "object" && value !== null && !Array.isArray(value);

/** The value at a dotted path of the document, or undefined. */
export function getIn(config: Dict, path: string): unknown {
  let at: unknown = config;
  for (const step of path.split(".")) {
    if (!isDict(at)) {
      return undefined;
    }
    at = at[step];
  }
  return at;
}

/** The document with the value at the path set (`undefined` removes it, and a group left empty goes with it). Nothing is changed in place. */
export function setIn(config: Dict, path: string, value: unknown): Dict {
  const [head, ...rest] = path.split(".");
  const key = head!;
  const next: Dict = { ...config };
  if (rest.length === 0) {
    if (value === undefined) {
      delete next[key];
    } else {
      next[key] = value;
    }
    return next;
  }
  const child = setIn(isDict(config[key]) ? (config[key] as Dict) : {}, rest.join("."), value);
  if (Object.keys(child).length === 0) {
    delete next[key];
  } else {
    next[key] = child;
  }
  return next;
}

// ── limits ──────────────────────────────────────────────────────────────────────────────────────────────────────────

export type LimitKey = "maxSteps" | "maxSeconds" | "maxTotalTokens" | "maxCostUsd" | "maxOperationTokens";

export type LimitField = {
  readonly key: LimitKey;
  readonly label: string;
  readonly help: string;
  readonly unit: string;
  readonly integer: boolean;
  /** Whether "No limit" (a stored `null`) is a valid value. */
  readonly nullable: boolean;
  /** What the engine uses when the type says nothing (`AI_LOOP_BUDGET_DEFAULTS`; a test holds this table to it); null: no limit. */
  readonly fallback: number | null;
  /** The number a person starts from when they switch "No limit" off and the default is no limit. */
  readonly starter: number;
};

export const LIMIT_FIELDS: readonly LimitField[] = [
  { key: "maxSteps", label: "Steps", help: "How many model calls one turn may make. A tool loop uses one step per round. Off: the turn runs until the model is done.", unit: "steps", integer: true, nullable: true, fallback: null, starter: 50 },
  { key: "maxSeconds", label: "Time", help: "How long a turn may take, in seconds. Time spent waiting for your answer to an approval does not count.", unit: "seconds", integer: false, nullable: true, fallback: null, starter: 300 },
  { key: "maxTotalTokens", label: "Tokens", help: "The input and output tokens one turn may use in all.", unit: "tokens", integer: true, nullable: true, fallback: null, starter: 200_000 },
  { key: "maxCostUsd", label: "Cost", help: "What the priced calls of one turn may cost, in US dollars.", unit: "USD", integer: false, nullable: true, fallback: null, starter: 5 },
  { key: "maxOperationTokens", label: "Side-call tokens", help: "What the calls a turn makes besides its own (a title, a summary, the facts to keep) may use.", unit: "tokens", integer: true, nullable: true, fallback: null, starter: 20_000 },
];

/** What a type says about one limit: nothing (the default applies), no limit, or a number. */
export type LimitState = { readonly kind: "default" } | { readonly kind: "none" } | { readonly kind: "value"; readonly value: number };

export const budgetPath = (key: LimitKey): string => `agent.budget.${key}`;

export function limitOf(config: Dict, key: LimitKey): LimitState {
  const stored = getIn(config, budgetPath(key));
  if (stored === null) {
    return { kind: "none" };
  }
  return typeof stored === "number" ? { kind: "value", value: stored } : { kind: "default" };
}

/** The document with the limit set as the state says. */
export function withLimit(config: Dict, key: LimitKey, state: LimitState): Dict {
  return setIn(config, budgetPath(key), state.kind === "default" ? undefined : state.kind === "none" ? null : state.value);
}

/** Whether the limit is off as the person sees it: stored as no limit, or unset where the engine's default is no limit. */
export function isNoLimit(field: LimitField, state: LimitState): boolean {
  return state.kind === "none" || (state.kind === "default" && field.fallback === null);
}

/** The number a field shows for a state: the stored one, else the default; "" when there is none. */
export function limitText(field: LimitField, state: LimitState): string {
  if (state.kind === "value") {
    return String(state.value);
  }
  return state.kind === "default" && field.fallback !== null ? String(field.fallback) : "";
}

export type ParsedLimit = { readonly ok: true; readonly state: LimitState } | { readonly ok: false; readonly error: string };

/** What a person typed into a limit's number box. Blank means "the default"; zero, negative and fractional-where-whole are refused. */
export function parseLimit(field: LimitField, text: string): ParsedLimit {
  const trimmed = text.trim();
  if (trimmed === "") {
    return { ok: true, state: { kind: "default" } };
  }
  const value = Number(trimmed);
  if (!Number.isFinite(value)) {
    return { ok: false, error: `${field.label} must be a number` };
  }
  if (value <= 0) {
    return { ok: false, error: `${field.label} must be more than 0` };
  }
  if (field.integer && !Number.isInteger(value)) {
    return { ok: false, error: `${field.label} must be a whole number` };
  }
  return { ok: true, state: { kind: "value", value } };
}

/** Whether a limit shows its default: it is left blank, or it is set to what the default already is. */
export function isDefaultLimit(field: LimitField, state: LimitState): boolean {
  return state.kind === "default" || (state.kind === "none" ? field.fallback === null : state.value === field.fallback);
}

export const sameLimit = (a: LimitState, b: LimitState): boolean => a.kind === b.kind && (a.kind !== "value" || a.value === (b as { value: number }).value);

// ── the other sections ──────────────────────────────────────────────────────────────────────────────────────────────

/** The engine's own count of tool calls at once, and of tries per call, when a type says nothing. */
export const DEFAULT_MAX_CONCURRENT = 4;
export const DEFAULT_MAX_ATTEMPTS = 3;

/** The value of the reasoning choice that clears the override. */
export const DEFAULT_CHOICE = "default";

/**
 * The reasoning choices of a model: the one that clears the override names the level the model uses on its own (marked as the default); a level equal
 * to it is that same choice, so it is not listed twice. A model that names no default level keeps a neutral name for it.
 */
export function reasoningChoicesOf(current: string, levels: readonly string[], defaultEffort: string | null): ChoiceSpec[] {
  const own = defaultEffort === null ? null : { value: DEFAULT_CHOICE, label: effortLabel(defaultEffort), isDefault: true as const };
  const listed = [...(current !== "" && current !== defaultEffort && !levels.includes(current) ? [current] : []), ...levels].filter((level) => level !== defaultEffort);
  return [own ?? { value: DEFAULT_CHOICE, label: "The model's own level" }, ...listed.map((level) => ({ value: level, label: effortLabel(level) }))];
}

export const MODEL_PATH = "agent.generation.text.model";
export const REASONING_PATH = "agent.generation.text.reasoning";
export const AUTO_APPROVE_PATH = "agent.approvals.autoApprove";
export const ON_DENY_PATH = "agent.approvals.onDeny";
export const MAX_CONCURRENT_PATH = "agent.tools.maxConcurrent";
export const BROWSER_PROFILE_PATH = "agent.browser.profile";
export const MAX_ATTEMPTS_PATH = "agent.tools.maxAttempts";

/** A choice of a select; `isDefault` marks the one a blank value stands for (it shows its own name, marked as the default). */
export type ChoiceSpec = { readonly value: string; readonly label: string; readonly isDefault?: true };

export const AUTO_APPROVE_CHOICES: readonly ChoiceSpec[] = [
  { value: "", label: "Ask before any tool that changes something", isDefault: true },
  { value: "read", label: "Run reading tools without asking" },
  { value: "write", label: "Run reading and writing tools without asking" },
  { value: "delete", label: "Run every tool without asking" },
];

export const ON_DENY_CHOICES: readonly ChoiceSpec[] = [
  { value: "", label: "End the turn", isDefault: true },
  { value: "tell_model", label: "Tell the model and go on" },
];

/** What a person typed for a whole number of at least 1 (blank: not set). */
export function parseCount(label: string, text: string): { readonly ok: true; readonly value: number | undefined } | { readonly ok: false; readonly error: string } {
  const trimmed = text.trim();
  if (trimmed === "") {
    return { ok: true, value: undefined };
  }
  const value = Number(trimmed);
  if (!Number.isInteger(value) || value < 1) {
    return { ok: false, error: `${label} must be a whole number of at least 1` };
  }
  return { ok: true, value };
}

/**
 * What a turn that ran out of steps says after the engine's own message ("Out of steps: 10 of 10 used. Raise max_steps, ..."): where
 * to change the limit. The engine's text stays neutral; the place is the app's. Null for any other ending.
 */
export function stepsHint(state: string, message: string | null, sessionType: string | null | undefined): string | null {
  if (state !== "exhausted" || message === null || !message.startsWith("Out of steps")) {
    return null;
  }
  return `Change the limit in Settings > Sessions > ${sessionType ?? "(the type of this session)"} > Limits.`;
}

// ── layers ──────────────────────────────────────────────────────────────────────────────────────────────────────────

/** `over` laid over `base`, group by group (a value of `over` wins, a `null` too; lists are replaced). Nothing is changed in place. */
export function mergeDicts(base: Dict, over: Dict): Dict {
  const next: Dict = { ...base };
  for (const [key, value] of Object.entries(over)) {
    next[key] = isDict(value) && isDict(base[key]) ? mergeDicts(base[key] as Dict, value) : value;
  }
  return next;
}

/** The auto-approve choices from the most careful to the widest: a session that is not an operator's may go no wider than its type. */
export const AUTO_APPROVE_ORDER: readonly string[] = AUTO_APPROVE_CHOICES.map((choice) => choice.value);

/** Whether `value` runs more tools without asking than `inherited` does (the type's own level; blank is the most careful). */
export function widensAutoApprove(inherited: unknown, value: string): boolean {
  const held = AUTO_APPROVE_ORDER.indexOf(typeof inherited === "string" ? inherited : "");
  return AUTO_APPROVE_ORDER.indexOf(value) > Math.max(held, 0);
}

/** Whether two documents say the same, whatever the order of their keys. */
export function sameDoc(a: unknown, b: unknown): boolean {
  if (isDict(a) && isDict(b)) {
    const names = Object.keys(a);
    return names.length === Object.keys(b).length && names.every((name) => name in b && sameDoc(a[name], b[name]));
  }
  return Array.isArray(a) && Array.isArray(b) ? a.length === b.length && a.every((item, at) => sameDoc(item, b[at])) : a === b;
}
