import { perMillionToPerToken, perTokenToPerMillion } from "./Price";


export type Dict = Record<string, unknown>;

export const FieldKind = { Text: "text", Int: "int", List: "list", Names: "names", Price: "price", Fraction: "fraction", Bool: "bool", Credential: "credential", Key: "key" } as const;
export type FieldKind = (typeof FieldKind)[keyof typeof FieldKind];

export type FieldSpec = {
  readonly id: string;
  readonly path: readonly string[];
  readonly label: string;
  readonly kind: FieldKind;
  readonly help?: string;
};

export const fieldSpec = (path: string, label: string, kind: FieldKind, help?: string): FieldSpec => ({ id: path, path: path.split("."), label, kind, ...(help === undefined ? {} : { help }) });

export const MODEL_FIELDS: readonly FieldSpec[] = [
  fieldSpec("name", "Name", FieldKind.Text),
  fieldSpec("description", "Description", FieldKind.Text),
  fieldSpec("context_length", "Window (tokens)", FieldKind.Int),
  fieldSpec("top_provider.max_completion_tokens", "Max output (tokens)", FieldKind.Int),
  fieldSpec("default_parameters.temperature", "Default randomness (0 to 1)", FieldKind.Fraction, "Used when a session sets none."),
  fieldSpec("default_parameters.top_p", "Default top P (0 to 1)", FieldKind.Fraction, "Used when a session sets none."),
  fieldSpec("reasoning.default_effort", "Default reasoning", FieldKind.Text, "One of: off, minimal, low, medium, high, xhigh, max. Used when a session sets none."),
  fieldSpec("architecture.input_modalities", "Input modalities", FieldKind.Names, "Names separated by commas: text, image, file, audio, video."),
  fieldSpec("architecture.output_modalities", "Output modalities", FieldKind.Names, "Names separated by commas: text, embeddings."),
  fieldSpec("supported_parameters", "Parameters", FieldKind.List, "Separated by commas."),
  fieldSpec("reasoning.supported_efforts", "Reasoning efforts", FieldKind.List, "Separated by commas: low, medium, high."),
  fieldSpec("pricing.prompt", "Input price (USD per million tokens)", FieldKind.Price),
  fieldSpec("pricing.completion", "Output price (USD per million tokens)", FieldKind.Price),
  fieldSpec("pricing.input_cache_read", "Cache read price (USD per million tokens)", FieldKind.Price),
  fieldSpec("pricing.input_cache_write", "Cache write price (USD per million tokens)", FieldKind.Price),
];

export const PROVIDER_FIELDS: readonly FieldSpec[] = [
  fieldSpec("protocol", "Protocol", FieldKind.Text, "How the engine talks to it, such as bedrock or ollama."),
  fieldSpec("connection.region", "Region", FieldKind.Text),
  fieldSpec("connection.base_url", "Base URL", FieldKind.Text),
  fieldSpec("credential_ref", "Credential reference", FieldKind.Credential, "A name such as secret:env:NAME. A key is never typed here."),
  fieldSpec("enabled", "Enabled", FieldKind.Bool),
];

export const LINK_OWN_FIELDS: readonly FieldSpec[] = [
  fieldSpec("model", "Model", FieldKind.Text, "The model it serves, or none when it is complete on its own."),
  fieldSpec("key", "Key", FieldKind.Key, "1 to 32 letters and digits: the short name that picks this link."),
  fieldSpec("enabled", "Enabled", FieldKind.Bool),
];

export const getAt = (value: unknown, path: readonly string[]): unknown => {
  let at: unknown = value;
  for (const step of path) {
    if (at === null || typeof at !== "object" || Array.isArray(at)) {
      return undefined;
    }
    at = (at as Dict)[step];
  }
  return at === null ? undefined : at;
};

export function setAt(target: Dict, path: readonly string[], value: unknown): Dict {
  let at = target;
  for (const step of path.slice(0, -1)) {
    const next = at[step];
    at[step] = typeof next === "object" && next !== null ? next : {};
    at = at[step] as Dict;
  }
  at[path[path.length - 1]!] = value;
  return target;
}

export const resetPatch = (field: FieldSpec): Dict => setAt({}, field.path, null);


const CREDENTIAL_REF = /^[a-z][a-z0-9_]*:[a-z][a-z0-9_]*:[A-Za-z0-9_.-]{1,64}$/;
const KEY_LOOKING = /^(sk-|sk_|AKIA|ASIA|ghp_|xox[abp]-|AIza)/;

export function credentialProblem(text: string): string | null {
  const value = text.trim();
  if (KEY_LOOKING.test(value) || (!value.includes(":") && value.length >= 20)) {
    return "This looks like a key. Give the name of where it is kept, such as secret:env:NAME.";
  }
  return CREDENTIAL_REF.test(value) ? null : "A credential reference is a name such as secret:env:NAME.";
}


export type Parsed = { readonly ok: true; readonly value: unknown } | { readonly ok: false; readonly error: string };
const good = (value: unknown): Parsed => ({ ok: true, value });
const bad = (error: string): Parsed => ({ ok: false, error });

const items = (text: string): string[] => [...new Set(text.split(/[,\n]/).map((one) => one.trim()).filter((one) => one !== ""))];

export function parseField(field: FieldSpec, text: string): Parsed {
  const value = text.trim();
  switch (field.kind) {
    case FieldKind.Text:
      return good(value);
    case FieldKind.Int:
      return /^[1-9]\d*$/.test(value) ? good(Number(value)) : bad(`${field.label}: a whole number above 0.`);
    case FieldKind.List:
    case FieldKind.Names:
      return items(value).length > 0 ? good(items(value)) : bad(`${field.label}: at least one name.`);
    case FieldKind.Price: {
      const perToken = perMillionToPerToken(value);
      return perToken === null ? bad(`${field.label}: a number such as 3 or 0.25.`) : good(perToken);
    }
    case FieldKind.Fraction: {
      const number = Number(value);
      return value !== "" && Number.isFinite(number) && number >= 0 && number <= 1 ? good(number) : bad(`${field.label}: a number from 0 to 1.`);
    }
    case FieldKind.Bool:
      return value === "true" || value === "false" ? good(value === "true") : bad(`${field.label}: on or off.`);
    case FieldKind.Credential: {
      const problem = credentialProblem(value);
      return problem === null ? good(value) : bad(problem);
    }
    case FieldKind.Key:
      return /^[A-Za-z0-9]{1,32}$/.test(value) ? good(value) : bad("Key: 1 to 32 letters and digits.");
  }
}

export const isLocked = (field: FieldSpec, value: unknown): boolean => field.kind === FieldKind.Names && Array.isArray(value) && value.some((one) => typeof one !== "string");

export function formatField(field: FieldSpec, value: unknown): string {
  if (value === undefined || value === null) {
    return "";
  }
  switch (field.kind) {
    case FieldKind.Price:
      return typeof value === "string" ? (perTokenToPerMillion(value) ?? value) : String(value);
    case FieldKind.List:
    case FieldKind.Names:
      return Array.isArray(value) ? value.map((one) => (typeof one === "string" ? one : String((one as Dict)["type"] ?? ""))).join(", ") : String(value);
    default:
      return String(value);
  }
}

export const initialDraft = (fields: readonly FieldSpec[], current: Dict | undefined): Record<string, string> =>
  Object.fromEntries(fields.map((field) => [field.id, formatField(field, getAt(current, field.path))]));

export type PatchResult = { readonly patch: Dict; readonly errors: Readonly<Record<string, string>> };

export function buildPatch(fields: readonly FieldSpec[], current: Dict | undefined, draft: Readonly<Record<string, string>>): PatchResult {
  const patch: Dict = {};
  const errors: Record<string, string> = {};
  for (const field of fields) {
    const before = getAt(current, field.path);
    if (isLocked(field, before)) {
      continue;
    }
    const text = (draft[field.id] ?? "").trim();
    if (text === formatField(field, before)) {
      continue;
    }
    if (text === "") {
      setAt(patch, field.path, null);
      continue;
    }
    const parsed = parseField(field, text);
    if (parsed.ok) {
      setAt(patch, field.path, parsed.value);
    } else {
      errors[field.id] = parsed.error;
    }
  }
  return { patch, errors };
}

export function splitNulls(patch: Dict): { readonly set: Dict; readonly unset: Dict } {
  const set: Dict = {};
  const unset: Dict = {};
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) {
      unset[key] = null;
    } else if (typeof value === "object" && !Array.isArray(value)) {
      const inner = splitNulls(value as Dict);
      if (Object.keys(inner.set).length > 0) {
        set[key] = inner.set;
      }
      if (Object.keys(inner.unset).length > 0) {
        unset[key] = inner.unset;
      }
    } else {
      set[key] = value;
    }
  }
  return { set, unset };
}
