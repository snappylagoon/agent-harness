
import { effortLabel } from "../chat/Models";

export type Dict = Record<string, unknown>;

const isDict = (value: unknown): value is Dict => typeof value === "object" && value !== null && !Array.isArray(value);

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


export type LimitKey = "maxSteps" | "maxSeconds" | "maxTotalTokens" | "maxCostUsd" | "maxOperationTokens";

export type LimitField = {
  readonly key: LimitKey;
  readonly label: string;
  readonly help: string;
  readonly unit: string;
  readonly integer: boolean;
  readonly nullable: boolean;
  readonly fallback: number | null;
  readonly starter: number;
};

export const LIMIT_FIELDS: readonly LimitField[] = [
  { key: "maxSteps", label: "Steps", help: "How many model calls one turn may make. A tool loop uses one step per round. Off: the turn runs until the model is done.", unit: "steps", integer: true, nullable: true, fallback: null, starter: 50 },
  { key: "maxSeconds", label: "Time", help: "How long a turn may take, in seconds. Time spent waiting for your answer to an approval does not count. A sub-agent is not hard-stopped: tool calls are turned off and it is steered to summarize its work (Claude, Codex and other CLI harnesses have no sub-agent time limit).", unit: "seconds", integer: false, nullable: true, fallback: null, starter: 300 },
  { key: "maxTotalTokens", label: "Tokens", help: "The input and output tokens one turn may use in all.", unit: "tokens", integer: true, nullable: true, fallback: null, starter: 200_000 },
  { key: "maxCostUsd", label: "Cost", help: "What the priced calls of one turn may cost, in US dollars.", unit: "USD", integer: false, nullable: true, fallback: null, starter: 5 },
  { key: "maxOperationTokens", label: "Side-call tokens", help: "What the calls a turn makes besides its own (a title, a summary, the facts to keep) may use.", unit: "tokens", integer: true, nullable: true, fallback: null, starter: 20_000 },
];

export type LimitState = { readonly kind: "default" } | { readonly kind: "none" } | { readonly kind: "value"; readonly value: number };

export const budgetPath = (key: LimitKey): string => `agent.budget.${key}`;

export function limitOf(config: Dict, key: LimitKey): LimitState {
  const stored = getIn(config, budgetPath(key));
  if (stored === null) {
    return { kind: "none" };
  }
  return typeof stored === "number" ? { kind: "value", value: stored } : { kind: "default" };
}

export function withLimit(config: Dict, key: LimitKey, state: LimitState): Dict {
  return setIn(config, budgetPath(key), state.kind === "default" ? undefined : state.kind === "none" ? null : state.value);
}

export function isNoLimit(field: LimitField, state: LimitState): boolean {
  return state.kind === "none" || (state.kind === "default" && field.fallback === null);
}

export function limitText(field: LimitField, state: LimitState): string {
  if (state.kind === "value") {
    return String(state.value);
  }
  return state.kind === "default" && field.fallback !== null ? String(field.fallback) : "";
}

export type ParsedLimit = { readonly ok: true; readonly state: LimitState } | { readonly ok: false; readonly error: string };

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

export function isDefaultLimit(field: LimitField, state: LimitState): boolean {
  return state.kind === "default" || (state.kind === "none" ? field.fallback === null : state.value === field.fallback);
}

export const sameLimit = (a: LimitState, b: LimitState): boolean => a.kind === b.kind && (a.kind !== "value" || a.value === (b as { value: number }).value);


export const DEFAULT_MAX_CONCURRENT = 4;
export const DEFAULT_MAX_ATTEMPTS = 3;

export const DEFAULT_CHOICE = "default";

export function reasoningChoicesOf(current: string, levels: readonly string[], defaultEffort: string | null): ChoiceSpec[] {
  const own = defaultEffort === null ? null : { value: DEFAULT_CHOICE, label: effortLabel(defaultEffort), isDefault: true as const };
  const listed = [...(current !== "" && current !== defaultEffort && !levels.includes(current) ? [current] : []), ...levels].filter((level) => level !== defaultEffort);
  return [own ?? { value: DEFAULT_CHOICE, label: "The model's own level" }, ...listed.map((level) => ({ value: level, label: effortLabel(level) }))];
}

export const MODEL_PATH = "agent.generation.text.model";
export const REASONING_PATH = "agent.generation.text.reasoning";
export const AUTO_APPROVE_PATH = "agent.approvals.autoApprove";
export const ON_DENY_PATH = "agent.approvals.onDeny";
export const PERMISSION_MODE_PATH = "agent.permissions.mode";
export const MAX_CONCURRENT_PATH = "agent.tools.maxConcurrent";
export const BROWSER_PROFILE_PATH = "agent.browser.profile";
export const MAX_ATTEMPTS_PATH = "agent.tools.maxAttempts";

export type ChoiceSpec = { readonly value: string; readonly label: string; readonly isDefault?: true };

export const AUTO_APPROVE_CHOICES: readonly ChoiceSpec[] = [
  { value: "", label: "Ask before any tool that changes something", isDefault: true },
  { value: "read", label: "Run reading tools without asking" },
  { value: "write", label: "Run reading and writing tools without asking" },
  { value: "delete", label: "Run every tool without asking" },
];

/** The mode a session starts in, most careful first. Always ask is what a layer that sets nothing means. */
export const PERMISSION_MODE_CHOICES: readonly ChoiceSpec[] = [
  { value: "manual", label: "Always ask", isDefault: true },
  { value: "auto", label: "Auto decide" },
  { value: "bypass_permissions", label: "Full access" },
];

export const ON_DENY_CHOICES: readonly ChoiceSpec[] = [
  { value: "", label: "End the turn", isDefault: true },
  { value: "tell_model", label: "Tell the model and go on" },
];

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

export function stepsHint(state: string, message: string | null, sessionType: string | null | undefined): string | null {
  if (state !== "exhausted" || message === null || !message.startsWith("Out of steps")) {
    return null;
  }
  return `Change the limit in Settings > Sessions > ${sessionType ?? "(the type of this session)"} > Limits.`;
}


export function mergeDicts(base: Dict, over: Dict): Dict {
  const next: Dict = { ...base };
  for (const [key, value] of Object.entries(over)) {
    next[key] = isDict(value) && isDict(base[key]) ? mergeDicts(base[key] as Dict, value) : value;
  }
  return next;
}

export const AUTO_APPROVE_ORDER: readonly string[] = AUTO_APPROVE_CHOICES.map((choice) => choice.value);

export function widensAutoApprove(inherited: unknown, value: string): boolean {
  const held = AUTO_APPROVE_ORDER.indexOf(typeof inherited === "string" ? inherited : "");
  return AUTO_APPROVE_ORDER.indexOf(value) > Math.max(held, 0);
}

/** Whether a mode is less careful than the one a layer above holds: only an operator may go there. */
export function widensPermissionMode(inherited: unknown, value: string): boolean {
  const order = PERMISSION_MODE_CHOICES.map((choice) => choice.value);
  const held = order.indexOf(typeof inherited === "string" ? inherited : "manual");
  return order.indexOf(value) > Math.max(held, 0);
}

export function sameDoc(a: unknown, b: unknown): boolean {
  if (isDict(a) && isDict(b)) {
    const names = Object.keys(a);
    return names.length === Object.keys(b).length && names.every((name) => name in b && sameDoc(a[name], b[name]));
  }
  return Array.isArray(a) && Array.isArray(b) ? a.length === b.length && a.every((item, at) => sameDoc(item, b[at])) : a === b;
}
