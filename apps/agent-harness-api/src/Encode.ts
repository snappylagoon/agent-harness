import { AiRole } from "@agent-harness/core";
import { sessionTurnCancelling } from "@agent-harness/sessions";
import type { z } from "zod";


const isPlain = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;

export function jsonable(value: unknown): unknown {
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (value instanceof AiRole) {
    return value.value;
  }
  if (value instanceof Uint8Array) {
    return Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString("base64");
  }
  if (value instanceof Map) {
    return Object.fromEntries([...value].map(([key, member]) => [String(key), jsonable(member)]));
  }
  if (value instanceof Set) {
    return [...value].map(jsonable);
  }
  if (Array.isArray(value)) {
    return value.map(jsonable);
  }
  if (isPlain(value)) {
    const plain = Object.fromEntries(Object.entries(value).filter(([, member]) => member !== undefined).map(([key, member]) => [key, jsonable(member)]));
    return "originTimelineId" in value && "cancelRequestedAt" in value && !("cancelling" in value) ? { ...plain, cancelling: sessionTurnCancelling(value as never) } : plain;
  }
  return value;
}

type Node = z.core.$ZodType;
type Def = { readonly type: string; readonly shape?: Readonly<Record<string, Node>>; readonly innerType?: Node };
const defOf = (schema: Node): Def => (schema as unknown as { _zod: { def: Def } })._zod.def;

function kindOf(schema: Node | undefined): "number" | "boolean" | "array" | "other" {
  let node = schema;
  while (node !== undefined) {
    const def = defOf(node);
    if (def.type === "number" || def.type === "int") return "number";
    if (def.type === "boolean") return "boolean";
    if (def.type === "array") return "array";
    if (def.innerType === undefined) return "other";
    node = def.innerType;
  }
  return "other";
}

export function coerceQuery(schema: z.ZodType, query: URLSearchParams, only?: readonly string[]): Record<string, unknown> {
  const shape = defOf(schema).shape ?? {};
  const out: Record<string, unknown> = {};
  for (const key of new Set(query.keys())) {
    if (only !== undefined && !only.includes(key)) {
      continue;
    }
    const values = query.getAll(key);
    switch (kindOf(shape[key])) {
      case "array":
        out[key] = values;
        break;
      case "number": {
        const number = Number(values[0]);
        out[key] = values[0] === "" || Number.isNaN(number) ? values[0] : number;
        break;
      }
      case "boolean":
        out[key] = values[0] === "true" ? true : values[0] === "false" ? false : values[0];
        break;
      default:
        out[key] = values[0];
    }
  }
  return out;
}

export const paramNames = (schema: z.ZodType): string[] => Object.keys(defOf(schema).shape ?? {});
