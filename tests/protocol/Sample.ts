import { z } from "zod";


type Node = z.core.$ZodType;
type Def = Record<string, unknown> & { type: string };
type Bag = { minimum?: number; maximum?: number; minLength?: number; maxLength?: number };

const defOf = (schema: Node): Def => (schema as unknown as { _zod: { def: Def } })._zod.def;
const bagOf = (schema: Node): Bag => {
  const bag: Bag = { ...((schema as unknown as { _zod: { bag?: Bag } })._zod.bag ?? {}) };
  const checks = (defOf(schema)["checks"] as { _zod: { def: { check: string; value?: number; inclusive?: boolean } } }[] | undefined) ?? [];
  for (const { _zod: { def } } of checks) {
    if (def.check === "greater_than" && typeof def.value === "number") {
      bag.minimum = Math.max(bag.minimum ?? def.value, def.value);
    }
    if (def.check === "less_than" && typeof def.value === "number") {
      bag.maximum = Math.min(bag.maximum ?? def.value, def.value);
    }
  }
  return bag;
};
const metaOf = (schema: Node): Record<string, unknown> => (z.globalRegistry.get(schema as z.ZodType) as Record<string, unknown> | undefined) ?? {};

const PATTERN_SAMPLES: Record<string, string> = {
  "^[0-9a-f]{16}$": "0123456789abcdef",
  "^[a-f0-9]{64}$": "a".repeat(64),
  "^[a-f0-9]{40}(?:[a-f0-9]{24})?$": "a".repeat(40),
};
const CUSTOM_SAMPLES = ["https://example.com"];
const patternOf = (schema: Node): string | undefined => {
  const checks = (defOf(schema)["checks"] as { _zod: { def: { check: string; format?: string; pattern?: RegExp } } }[] | undefined) ?? [];
  return checks.map(({ _zod: { def } }) => def).find((def) => def.check === "string_format" && def.format === "regex")?.pattern?.source;
};

const STRING_SAMPLES = ["https://example.com", "https://example.com/"];
const valid = (schema: Node, candidate: unknown): boolean => (schema as z.ZodType).safeParse(candidate).success;
const firstValid = (schema: Node, candidates: unknown[]): unknown => candidates.find((candidate) => valid(schema, candidate)) ?? candidates[0];

export function sample(schema: Node, pick = 0, depth = 0): unknown {
  if (depth > 14) {
    return null;
  }
  const def = defOf(schema);
  const bag = bagOf(schema);
  const next = (child: Node): unknown => sample(child, pick, depth + 1);
  switch (def.type) {
    case "string": {
      const format = metaOf(schema)["format"] ?? def["format"];
      if (format === "date-time" || format === "datetime") {
        return "2026-12-02T09:30:00.000Z";
      }
      if (format === "date") {
        return "2026-12-02";
      }
      const known = PATTERN_SAMPLES[patternOf(schema) ?? ""];
      if (known !== undefined) {
        return known;
      }
      const length = Math.min(Math.max(bag.minLength ?? 1, 1), bag.maxLength ?? 8);
      return firstValid(schema, ["x".repeat(length), ...STRING_SAMPLES]);
    }
    case "number":
    case "int": {
      const low = Math.max(bag.minimum ?? 1, 0);
      return bag.maximum !== undefined && bag.maximum < low ? bag.maximum : low === 0 ? 1 : low;
    }
    case "boolean":
      return true;
    case "null":
      return null;
    case "literal":
      return (def["values"] as unknown[])[0];
    case "enum": {
      const values = Object.values(def["entries"] as Record<string, unknown>);
      return values[pick % values.length];
    }
    case "object": {
      const shape = def["shape"] as Record<string, Node>;
      return Object.fromEntries(Object.entries(shape).map(([key, child]) => [key, next(child)]));
    }
    case "array": {
      const element = def["element"] as Node;
      return firstValid(schema, [0, 1, 2, 3].map((other) => [sample(element, pick + other, depth + 1)]));
    }
    case "record": {
      const keyType = def["keyType"] as Node;
      const key = defOf(keyType).type === "enum" ? String(Object.values(defOf(keyType)["entries"] as Record<string, unknown>)[0]) : "someKey";
      return { [key]: next(def["valueType"] as Node) };
    }
    case "optional":
    case "nullable":
    case "default":
    case "prefault":
    case "readonly":
    case "nonoptional":
      return next(def["innerType"] as Node);
    case "union": {
      const options = def["options"] as Node[];
      return next(options[pick % options.length]!);
    }
    case "pipe":
      return next(def["in"] as Node);
    case "lazy":
      return next((def["getter"] as () => Node)());
    case "unknown":
    case "any":
      return { innerKey: 1 };
    default:
      throw new Error(`no sample for schema type ${def.type}`);
  }
}

export function samples(schema: Node): unknown[] {
  const seen = new Map<string, unknown>();
  for (let pick = 0; pick < 4; pick += 1) {
    const value = sample(schema, pick);
    seen.set(JSON.stringify(value), value);
  }
  const all = [...seen.values()].map((value) => parsing(schema, value));
  const valid = all.filter((value) => (schema as z.ZodType).safeParse(value).success);
  return valid.length > 0 ? valid : all;
}

function parsing(schema: Node, value: unknown): unknown {
  const parse = (candidate: unknown): boolean => (schema as z.ZodType).safeParse(candidate).success;
  if (parse(value) || typeof value !== "object" || value === null || Array.isArray(value)) {
    return value;
  }
  const keys = Object.keys(value);
  for (let size = 1; size <= keys.length; size += 1) {
    for (let mask = 0; mask < 1 << keys.length; mask += 1) {
      const dropped = keys.filter((_key, index) => mask & (1 << index));
      if (dropped.length !== size) {
        continue;
      }
      const candidate = Object.fromEntries(Object.entries(value).filter(([key]) => !dropped.includes(key)));
      if (parse(candidate)) {
        return candidate;
      }
    }
  }
  return value;
}
