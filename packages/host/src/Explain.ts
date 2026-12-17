import { type AiCaller, DEFAULT_DELEGATION_REVIEW, OPERATIONS, OPERATION_IDS, operationIdOf, type OperationId, type AiPrompt } from "@agent-harness/core";
import { promptIdOf, type IPromptSource, AI_ROUTING_DEFAULTS } from "@agent-harness/agent";
import { AI_APPROVAL_DEFAULTS, AI_RECOVERY_DEFAULTS, AI_WAIT_DEFAULTS } from "@agent-harness/agent/records/AgentConfig";
import { AI_LOOP_BUDGET_DEFAULTS } from "@agent-harness/agent/records/Context";
import { DEFAULT_NOTES_ENABLED } from "./NoteName";
import { SessionRefused } from "@agent-harness/sessions/services";
import { builtinPrompt, isPromptOperation } from "@agent-harness/plugin-prompts";
import {
  DEFAULT_COMMANDS_DISABLED,
  DEFAULT_COMMANDS_ENABLED,
  DEFAULT_COMMANDS_WORKSPACE,
  DEFAULT_QUEUE_DEPTH,
  DEFAULT_QUEUE_EDIT_LEASE_SECONDS,
  DEFAULT_QUEUE_TTL_SECONDS,
  SessionConfigSchema,
} from "@agent-harness/sessions";
import { DEFAULT_OUTPUT_TOKENS, FILES_DEFAULTS, narrowedFiles } from "@agent-harness/sessions/SettingsLadder";

/**
 * The layers a setting can come from, lowest first. A higher layer that offers a value wins:
 * `code` (the default in the source), `file` (the deployment's files: plugins file, `config/prompts`), `type` (the session
 * type's settings in the database, latest version), `session` (the session's own settings over its type's, latest version), `call` (what one call asks for; the loop narrows, never widens).
 */
export { FILES_DEFAULTS };

type FilesPolicy = typeof FILES_DEFAULTS;
type SessionFilesSettings = NonNullable<Parameters<typeof narrowedFiles>[1]>;

export const SETTING_LAYERS = ["code", "file", "type", "agent", "session", "call"] as const;
export type SettingLayer = (typeof SETTING_LAYERS)[number];

/** One layer's offer for a key. */
export interface IOffered {
  readonly layer: SettingLayer;
  /** Where the value is written: `AI_RECOVERY_DEFAULTS`, `plugins row embedding`, `type chat v2`, ... */
  readonly origin: string;
  readonly value: unknown;
  /** True for the one that decides. */
  readonly applied: boolean;
}

export interface IExplained {
  readonly key: string;
  /** The effective value; `undefined` when no layer sets it (the code reads it as "off" or "inherit"). */
  readonly value: unknown;
  /** The layer that decided, or `unset`. */
  readonly layer: SettingLayer | "unset";
  readonly origin: string;
  /** Every layer that offers a value, lowest first. */
  readonly offered: readonly IOffered[];
}

export interface IExplainScope {
  /** The session type whose stored settings are the `type` layer. Default `chat`. */
  readonly sessionType?: string;
  /** Leave the session's own layer out (what a reset to inherited gives: its type's and its agent's). */
  readonly skipSession?: boolean;
  /** A session whose own settings are the `session` layer: its type is then the `type` layer, and `caller` must be allowed to view it. */
  readonly sessionId?: string;
  readonly caller?: AiCaller;
  /** What a call asks for (`generate`'s `settings`, the loop's own config): the keys under `agent.`, and `files.` as a `files` group. */
  readonly call?: object | null;
}

/** A key that is not a setting: lists the keys nearest to it. */
export class UnknownSettingError extends SessionRefused {
  constructor(
    readonly key: string,
    readonly matches: readonly string[],
  ) {
    super(
      "unknown_setting",
      matches.length === 0
        ? `unknown setting '${key}': no key is close to it`
        : `unknown setting '${key}': did you mean ${matches.map((match) => `'${match}'`).join(", ")}?`,
      { matches },
    );
    this.name = "UnknownSettingError";
  }
}

// ── the keys ────────────────────────────────────────────────────────────────────────────────────────────────────────

type WalkedDef = { readonly type?: string; readonly innerType?: Walked; readonly out?: Walked; readonly shape?: Record<string, Walked> };
type Walked = { readonly _zod?: { readonly def?: WalkedDef } };

/** The object under the wrappers a settings group has (optional, default, readonly, the preprocess pipe). */
function objectUnder(schema: Walked): Walked | null {
  let current: Walked | undefined = schema;
  for (let depth = 0; depth < 20 && current !== undefined; depth += 1) {
    const def: WalkedDef | undefined = current._zod?.def;
    if (def === undefined) {
      return null;
    }
    if (def.type === "object") {
      return current;
    }
    current = def.type === "pipe" ? def.out : def.innerType;
  }
  return null;
}

function leavesOf(schema: Walked, prefix: string, into: string[]): void {
  const object = objectUnder(schema);
  const shape = object?._zod?.def?.shape;
  if (shape === undefined) {
    into.push(prefix);
    return;
  }
  for (const [name, child] of Object.entries(shape)) {
    leavesOf(child, prefix === "" ? name : `${prefix}.${name}`, into);
  }
}

let leafKeys: readonly string[] | undefined;

/** Every dotted key of a session's settings (`SessionConfig`): read from its schema, so a new setting is a key at once. */
export function settingKeys(): readonly string[] {
  if (leafKeys === undefined) {
    const out: string[] = [];
    leavesOf(SessionConfigSchema as unknown as Walked, "", out);
    leafKeys = out;
  }
  return leafKeys;
}

// ── the code defaults ───────────────────────────────────────────────────────────────────────────────────────────────

function flatten(prefix: string, value: unknown, into: Map<string, unknown>): void {
  if (value !== null && typeof value === "object" && !Array.isArray(value)) {
    for (const [name, child] of Object.entries(value)) {
      flatten(`${prefix}.${name}`, child, into);
    }
    return;
  }
  into.set(prefix, value);
}

let defaults: ReadonlyMap<string, unknown> | undefined;

/** What the code uses when no layer says: the `*_DEFAULTS` tables, where each is declared. A key not here has no default (off, or inherit). */
export function codeDefaults(): ReadonlyMap<string, unknown> {
  if (defaults === undefined) {
    const out = new Map<string, unknown>();
    flatten("agent.approvals", AI_APPROVAL_DEFAULTS, out);
    flatten("agent.wait", AI_WAIT_DEFAULTS, out);
    flatten("agent.routing", AI_ROUTING_DEFAULTS, out);
    flatten("agent.generation.recovery", AI_RECOVERY_DEFAULTS, out);
    flatten("agent.budget", AI_LOOP_BUDGET_DEFAULTS, out);
    out.set("agent.generation.text.maxOutputTokens", DEFAULT_OUTPUT_TOKENS);
    for (const id of OPERATION_IDS) {
      const entry = OPERATIONS[id];
      // an operation that inherits its aspect's settings has its defaults at the aspect; the others at their own override
      const base = entry.inherits ? `operations.${entry.aspect}` : `operations.${entry.aspect}.operations.${entry.operation}`;
      out.set(`${base}.enabled`, entry.enabled);
      flatten(`${base}.options`, entry.optionDefaults, out);
    }
    out.set("queue.maxDepth", DEFAULT_QUEUE_DEPTH);
    out.set("queue.ttlSeconds", DEFAULT_QUEUE_TTL_SECONDS);
    out.set("queue.coalesce", true);
    out.set("queue.editLeaseSeconds", DEFAULT_QUEUE_EDIT_LEASE_SECONDS);
    out.set("commands.enabled", DEFAULT_COMMANDS_ENABLED);
    out.set("commands.disabled", DEFAULT_COMMANDS_DISABLED);
    out.set("commands.workspace", DEFAULT_COMMANDS_WORKSPACE);
    out.set("notes.enabled", DEFAULT_NOTES_ENABLED);
    out.set("delegation.review", DEFAULT_DELEGATION_REVIEW);
    flatten("files", FILES_DEFAULTS, out);
    defaults = out;
  }
  return defaults;
}

// ── near keys ───────────────────────────────────────────────────────────────────────────────────────────────────────

function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    const next = [i];
    for (let j = 1; j <= b.length; j += 1) {
      next.push(Math.min((next[j - 1] ?? 0) + 1, (row[j] ?? 0) + 1, (row[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1)));
    }
    row = next;
  }
  return row[b.length] ?? 0;
}

/** The keys under `key` when it names a group, else the ones whose spelling or last word is near it (at most five). */
export function closeKeys(key: string, keys: readonly string[]): readonly string[] {
  const under = keys.filter((candidate) => candidate.startsWith(`${key}.`));
  if (under.length > 0) {
    return under.slice(0, 5);
  }
  const lower = key.toLowerCase();
  const last = lower.split(".").pop() ?? lower;
  const scored = keys
    .map((candidate) => {
      const name = candidate.toLowerCase();
      const word = name.split(".").pop() ?? name;
      const near = Math.min(distance(lower, name), distance(last, word) + 2);
      return { candidate, near, hit: name.includes(lower) || word === last };
    })
    .filter((row) => row.hit || row.near <= Math.max(3, Math.floor(lower.length / 4)))
    .sort((a, b) => a.near - b.near || a.candidate.localeCompare(b.candidate));
  return scored.slice(0, 5).map((row) => row.candidate);
}

// ── the answer ──────────────────────────────────────────────────────────────────────────────────────────────────────

/** What the host gives `explain`: the pieces it reads, so this stays a function of values. */
export interface IExplainInput {
  /** `describe()`-style facts of the host's own keys (`embedding`, `tenant`, `storage`, `worker`), each with the layer that set it. */
  readonly host: Readonly<Record<string, { readonly value: unknown; readonly layer: SettingLayer; readonly origin: string }>>;
  /** The latest stored settings of the session, or null (it overrides nothing). */
  readonly session?: { readonly id: string; readonly version: number; readonly config: object } | null;
  /** The layer of the agent the session is bound to (already narrowed to the type: an agent never widens), or null. */
  readonly agent?: { readonly id: string; readonly revision: string; readonly config: object } | null;
  /** The latest stored settings of the session type, or null (none stored). */
  readonly type: { readonly code: string; readonly version: number; readonly config: object } | null;
  /** The `prompts` registry as the operations read it, and which plugin row put each id there. */
  readonly prompts: IPromptSource;
  readonly promptOwner: (promptId: string) => string | undefined;
}

function valueAt(source: object | null | undefined, path: readonly string[]): unknown {
  let current: unknown = source;
  for (const part of path) {
    if (current === null || typeof current !== "object") {
      return undefined;
    }
    current = (current as Record<string, unknown>)[part];
  }
  return current;
}

/**
 * The prompt id a `operations.<aspect>.prompt` or `operations.<aspect>.operations.<operation>.prompt` key is of (the same keys
 * under `agent.` too); null for any other key. The aspect's own prompt is the one of its operation that inherits its settings.
 */
function promptKey(key: string): { readonly id: string } | null {
  const parts = key.split(".");
  const rest = parts[0] === "agent" ? parts.slice(1) : parts;
  if (rest[0] !== "operations" || rest[rest.length - 1] !== "prompt") {
    return null;
  }
  const aspect = rest[1];
  const named = rest.length === 5 && rest[2] === "operations" ? rest[3] : rest.length === 3 ? OPERATION_IDS.map((id) => OPERATIONS[id]).find((entry) => entry.aspect === aspect && entry.inherits)?.operation : undefined;
  const id: OperationId | null = aspect === undefined || named === undefined ? null : operationIdOf(aspect, named);
  return id === null ? null : { id: promptIdOf(id) };
}

function templateOf(prompt: AiPrompt | string | null): string | null {
  return prompt === null ? null : typeof prompt === "string" ? prompt : prompt.template;
}

/** A key spelled in snake_case (`files.max_bytes`, the wire spelling of the docs) as the camelCase key of the schema. */
function spelledAsKey(asked: string, input: IExplainInput): string {
  if (settingKeys().includes(asked) || input.host[asked] !== undefined) {
    return asked;
  }
  const camel = asked.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase());
  return settingKeys().includes(camel) ? camel : asked;
}

type Offer = Omit<IOffered, "applied">;

/** The `files.*` keys only narrow: how a layer's value meets the value below it. */
function narrowingOf(key: string): ((below: unknown, over: unknown) => unknown) | null {
  const field = key.slice("files.".length) as keyof FilesPolicy;
  if (!(field in FILES_DEFAULTS)) {
    return null;
  }
  return (below, over) =>
    narrowedFiles({ ...FILES_DEFAULTS, [field]: below } as FilesPolicy, { [field]: over } as SessionFilesSettings)[field];
}

/** The offers of a narrow-only key: one that is wider than the value below it is shown and not applied. */
function narrowOffers(offered: readonly Offer[], narrow: (below: unknown, over: unknown) => unknown): (Offer & { applies: boolean })[] {
  let current: unknown;
  let seen = false;
  return offered.map((row) => {
    const next = seen ? narrow(current, row.value) : row.value;
    const applies = !seen || JSON.stringify(next) === JSON.stringify(row.value);
    if (!applies) {
      return { ...row, origin: `${row.origin} (wider than the layer below: narrowed to ${JSON.stringify(next)})`, applies };
    }
    seen = true;
    current = next;
    return { ...row, applies };
  });
}

/** `explain` over the host's pieces: the effective value of `key`, the layer that decided, and what every layer offered. */
export function explainSetting(asked: string, input: IExplainInput, scope: IExplainScope = {}): IExplained {
  const key = spelledAsKey(asked, input);
  const offered: Omit<IOffered, "applied">[] = [];
  const hostKey = input.host[key];
  if (hostKey !== undefined) {
    offered.push({ layer: hostKey.layer, origin: hostKey.origin, value: hostKey.value });
  } else {
    if (!settingKeys().includes(key)) {
      throw new UnknownSettingError(key, closeKeys(key, [...settingKeys(), ...Object.keys(input.host)]));
    }
    const path = key.split(".");
    const code = codeDefaults();
    const prompt = promptKey(key);
    if (code.has(key)) {
      offered.push({ layer: "code", origin: "default in the source", value: code.get(key) });
    }
    if (prompt !== null) {
      const built = isPromptOperation(prompt.id) ? builtinPrompt(prompt.id) : null;
      if (built !== null) {
        offered.push({ layer: "code", origin: `built-in ${prompt.id}`, value: built.template });
      }
      const file = templateOf(input.prompts.get(prompt.id));
      if (file !== null) {
        offered.push({ layer: "file", origin: `prompts registry ${prompt.id} (plugin row ${input.promptOwner(prompt.id) ?? "?"})`, value: file });
      }
    }
    const stored = valueAt(input.type?.config, path);
    if (stored !== undefined && input.type !== null) {
      offered.push({ layer: "type", origin: `session type ${input.type.code} settings v${input.type.version}`, value: stored });
    }
    const agentSet = valueAt(input.agent?.config, path);
    if (agentSet !== undefined && input.agent !== null && input.agent !== undefined) {
      offered.push({ layer: "agent", origin: `agent ${input.agent.id} (revision ${input.agent.revision})`, value: agentSet });
    }
    const own = valueAt(input.session?.config, path);
    if (own !== undefined && input.session !== null && input.session !== undefined) {
      offered.push({ layer: "session", origin: `session ${input.session.id} settings v${input.session.version}`, value: own });
    }
    const callAsked = path[0] === "agent" ? valueAt(scope.call, path.slice(1)) : path[0] === "files" ? valueAt(scope.call, path) : undefined;
    if (callAsked !== undefined) {
      offered.push({ layer: "call", origin: "this call (the loop refuses a widened limit)", value: callAsked });
    }
  }
  const narrowing = key.startsWith("files.") ? narrowingOf(key) : null;
  const decided = narrowing === null ? offered.map((row) => ({ ...row, applies: true })) : narrowOffers(offered, narrowing);
  const last = decided.findLastIndex((row) => row.applies);
  const rows = decided.map(({ applies: _applies, ...row }, index) => ({ ...row, applied: index === last }));
  const winner = rows[last];
  return winner === undefined
    ? { key, value: undefined, layer: "unset", origin: "no layer sets it", offered: rows }
    : { key, value: winner.value, layer: winner.layer, origin: winner.origin, offered: rows };
}
