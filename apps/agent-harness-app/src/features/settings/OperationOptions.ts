import { OperationField, readField, setField } from "../operations/Settings";
import type { Dict, OperationScope } from "../operations/Settings";

// The pure part of the typed options of an operation card: the fields a JSON Schema of the catalogue describes (number, boolean, enum, string list, text),
// and the edit of one of them in the `options` of a scope. A schema type the card cannot draw is left out; the Advanced (JSON) box still reaches it.

export type OptionKind = "boolean" | "number" | "enum" | "list" | "text";

export type OptionField = {
  /** Where the value lives under the options: `["labels", "mode"]`. */
  readonly path: readonly string[];
  readonly label: string;
  readonly description: string | undefined;
  readonly kind: OptionKind;
  readonly integer: boolean;
  readonly min: number | undefined;
  readonly max: number | undefined;
  readonly choices: readonly string[];
  /** The default the schema names, when it names one. */
  readonly fallback: unknown;
};

const isDict = (value: unknown): value is Dict => typeof value === "object" && value !== null && !Array.isArray(value);
const words = (text: string): string => text.replaceAll("_", " ");
const labelOf = (name: string): string => (name === "" ? name : words(name)[0]!.toUpperCase() + words(name).slice(1));

/** A schema with its `anyOf` of `null` and the value unwrapped (what a sparse optional field is made of). */
function unwrap(schema: Dict): Dict {
  const branches = [schema["anyOf"], schema["oneOf"]].find(Array.isArray) as unknown[] | undefined;
  if (branches === undefined) {
    return schema;
  }
  const live = branches.filter((branch): branch is Dict => isDict(branch) && branch["type"] !== "null");
  const consts = live.flatMap((branch) => (branch["const"] === undefined ? [] : [branch["const"]]));
  if (live.length > 1 && consts.length === live.length) {
    return { ...schema, enum: consts, type: "string", anyOf: undefined, oneOf: undefined };
  }
  return live[0] === undefined ? schema : { ...schema, ...live[0], anyOf: undefined, oneOf: undefined };
}

function fieldOf(path: readonly string[], schema: Dict): OptionField | null {
  const kind = ((): OptionKind | null => {
    if (Array.isArray(schema["enum"])) {
      return "enum";
    }
    if (schema["type"] === "boolean") {
      return "boolean";
    }
    if (schema["type"] === "number" || schema["type"] === "integer") {
      return "number";
    }
    if (schema["type"] === "string") {
      return "text";
    }
    return schema["type"] === "array" && isDict(schema["items"]) && unwrap(schema["items"])["type"] === "string" ? "list" : null;
  })();
  if (kind === null) {
    return null;
  }
  const number = (name: string): number | undefined => (typeof schema[name] === "number" ? (schema[name] as number) : undefined);
  return {
    path,
    label: labelOf(path[path.length - 1]!),
    description: typeof schema["description"] === "string" ? schema["description"] : undefined,
    kind,
    integer: schema["type"] === "integer",
    min: number("minimum") ?? number("exclusiveMinimum"),
    max: number("maximum"),
    choices: Array.isArray(schema["enum"]) ? schema["enum"].map(String) : [],
    fallback: schema["default"],
  };
}

/** The fields of an options schema, in its order; an object inside is flattened into dotted paths (`labels.mode`). */
export function optionFieldsOf(schema: Dict, path: readonly string[] = []): OptionField[] {
  const properties = unwrap(schema)["properties"];
  if (!isDict(properties)) {
    return [];
  }
  return Object.entries(properties).flatMap(([name, raw]) => {
    if (!isDict(raw)) {
      return [];
    }
    const own = unwrap(raw);
    if (isDict(own["properties"])) {
      return optionFieldsOf(own, [...path, name]);
    }
    const field = fieldOf([...path, name], own);
    return field === null ? [] : [field];
  });
}

export const pathKey = (path: readonly string[]): string => path.join(".");

/** The value one option holds in the scope's options as stored (`undefined`: the layer does not set it). */
export function readOption(value: Dict | undefined, scope: OperationScope, path: readonly string[]): unknown {
  let at: unknown = readField(value, scope, OperationField.Options);
  for (const name of path) {
    at = isDict(at) ? at[name] : undefined;
  }
  return at;
}

function withPath(options: Dict, path: readonly string[], leaf: unknown): Dict {
  const [head, ...rest] = path;
  const next: Dict = { ...options };
  if (rest.length === 0) {
    if (leaf === undefined) {
      delete next[head!];
    } else {
      next[head!] = leaf;
    }
    return next;
  }
  const child = withPath(isDict(options[head!]) ? (options[head!] as Dict) : {}, rest, leaf);
  if (Object.keys(child).length === 0) {
    delete next[head!];
  } else {
    next[head!] = child;
  }
  return next;
}

/** Sets one option (undefined removes it, and a group left empty goes with it). */
export function setOptionAt(value: Dict | undefined, scope: OperationScope, path: readonly string[], leaf: unknown): Dict {
  const stored = readField(value, scope, OperationField.Options);
  return setField(value, scope, OperationField.Options, withPath(isDict(stored) ? stored : {}, path, leaf));
}

/** A typed text as the option's value: a number field takes a number (blank removes it, junk is `null`), a list takes one item per line. */
export function parseOption(field: OptionField, text: string): unknown | null {
  const trimmed = text.trim();
  if (field.kind === "list") {
    const items = text.split("\n").map((line) => line.trim()).filter((line) => line !== "");
    return items.length === 0 ? undefined : items;
  }
  if (trimmed === "") {
    return undefined;
  }
  if (field.kind !== "number") {
    return text;
  }
  const number = Number(trimmed);
  const ok = Number.isFinite(number) && (!field.integer || Number.isInteger(number)) && (field.min === undefined || number >= field.min) && (field.max === undefined || number <= field.max);
  return ok ? number : null;
}
