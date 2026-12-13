import { z } from "zod";

import { VERBATIM_META_KEY } from "../wire/Verbatim";

// Case mapping between the SDK's camelCase and the wire's snake_case (docs/specs/PROTOCOL_CATALOGUE.md, 1.1), driven by the schemas,
// which are written in wire spelling:
//
//   toWire(schema, value)    camelCase keys to the schema's snake_case keys (SDK to server)
//   fromWire(schema, value)  snake_case keys to camelCase (server to SDK)
//
// The rule is deterministic: `fromWire` turns `_x` into `X` (`session_id` to `sessionId`, `input_cache_write_1h` to
// `inputCacheWrite1h`); `toWire` finds the schema key whose camelCase spelling the key has, so a key with a digit round trips.
// What is never converted:
//   - an open map (`z.record`, `z.unknown`): its keys belong to the caller or to a schema outside the catalogue (`labels`,
//     `metadata`, tool `input`, `error.details`); the values of a record are still walked by its value schema;
//   - a schema marked `verbatim` (E1: `settings`; E2: the feed line) and everything under it.

type Node = z.core.$ZodType;

type Def = {
  readonly type: string;
  readonly shape?: Readonly<Record<string, Node>>;
  readonly element?: Node;
  readonly innerType?: Node;
  readonly options?: readonly Node[];
  readonly valueType?: Node;
  readonly in?: Node;
  readonly getter?: () => Node;
  readonly items?: readonly Node[];
  readonly rest?: Node | null;
};

const defOf = (schema: Node): Def => (schema as unknown as { _zod: { def: Def } })._zod.def;

/** `sessionId` to `session_id`. */
export const toSnake = (key: string): string => key.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);

/** `session_id` to `sessionId`; `input_cache_write_1h` to `inputCacheWrite1h`. */
export const toCamel = (key: string): string => key.replace(/_([a-z0-9])/g, (_match, letter: string) => letter.toUpperCase());

/** Whether a schema is marked as keeping its field names. */
export function isVerbatim(schema: Node): boolean {
  return (z.globalRegistry.get(schema as z.ZodType) as Record<string, unknown> | undefined)?.[VERBATIM_META_KEY] === "verbatim";
}

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;

const camelIndexes = new WeakMap<object, Map<string, string>>();

/** The schema's keys by their camelCase spelling. */
function camelIndex(shape: Readonly<Record<string, Node>>): Map<string, string> {
  let index = camelIndexes.get(shape);
  if (index === undefined) {
    index = new Map(Object.keys(shape).map((key) => [toCamel(key), key]));
    camelIndexes.set(shape, index);
  }
  return index;
}

type Direction = "toWire" | "fromWire";

const accepts = (schema: Node, value: unknown): boolean => (schema as z.ZodType).safeParse(value).success;

/** How many of the value's keys an option's own field schemas accept: a loose measure to pick the likeliest union option for a partial value. */
function fit(option: Node, value: unknown): number {
  const def = defOf(option);
  if (def.type === "union") {
    return Math.max(0, ...(def.options ?? []).map((inner) => fit(inner, value)));
  }
  if (def.type !== "object" || !isPlainObject(value)) {
    return 0;
  }
  const shape = def.shape ?? {};
  return Object.entries(value).filter(([key, child]) => shape[key] !== undefined && accepts(shape[key]!, child)).length;
}

/** The union option that takes the value as is, else (a partial value) the one that fits best, the first on a tie. */
function pickOption(options: readonly Node[], value: unknown): Node | undefined {
  const exact = options.find((option) => accepts(option, value));
  if (exact !== undefined) {
    return exact;
  }
  let best: Node | undefined = options[0];
  let bestFit = -1;
  for (const option of options) {
    const score = fit(option, value);
    if (score > bestFit) {
      best = option;
      bestFit = score;
    }
  }
  return best;
}

function walk(schema: Node, value: unknown, direction: Direction): unknown {
  if (value === null || value === undefined || isVerbatim(schema)) {
    return value;
  }
  const def = defOf(schema);
  switch (def.type) {
    case "object": {
      if (!isPlainObject(value)) {
        return value;
      }
      const shape = def.shape ?? {};
      const index = camelIndex(shape);
      const out: Record<string, unknown> = {};
      for (const [key, child] of Object.entries(value)) {
        const wireKey = direction === "toWire" ? (Object.hasOwn(shape, key) ? key : (index.get(key) ?? toSnake(key))) : key;
        const outKey = direction === "toWire" ? wireKey : toCamel(key);
        const childSchema = shape[wireKey];
        out[outKey] = childSchema === undefined ? child : walk(childSchema, child, direction);
      }
      return out;
    }
    case "array":
      return Array.isArray(value) && def.element !== undefined ? value.map((item) => walk(def.element!, item, direction)) : value;
    case "tuple":
      return Array.isArray(value)
        ? value.map((item, position) => {
            const child = def.items?.[position] ?? def.rest ?? undefined;
            return child === undefined ? item : walk(child, item, direction);
          })
        : value;
    case "record": {
      if (!isPlainObject(value) || def.valueType === undefined) {
        return value;
      }
      return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, walk(def.valueType!, child, direction)]));
    }
    case "optional":
    case "nullable":
    case "default":
    case "prefault":
    case "nonoptional":
    case "readonly":
    case "catch":
      return def.innerType === undefined ? value : walk(def.innerType, value, direction);
    case "pipe":
      return def.in === undefined ? value : walk(def.in, value, direction);
    case "lazy":
      return def.getter === undefined ? value : walk(def.getter(), value, direction);
    case "union": {
      const options = def.options ?? [];
      if (direction === "fromWire") {
        const chosen = pickOption(options, value);
        return chosen === undefined ? value : walk(chosen, value, direction);
      }
      for (const option of options) {
        const converted = walk(option, value, direction);
        if (accepts(option, converted)) {
          return converted;
        }
      }
      return options[0] === undefined ? value : walk(options[0], value, direction);
    }
    default:
      return value;
  }
}

/** SDK to wire: camelCase keys become the schema's snake_case keys. The schema is in wire spelling. */
export function toWire<T extends z.ZodType>(schema: T, value: unknown): unknown {
  return walk(schema, value, "toWire");
}

/** Wire to SDK: snake_case keys become camelCase. */
export function fromWire<T extends z.ZodType>(schema: T, value: unknown): unknown {
  return walk(schema, value, "fromWire");
}
