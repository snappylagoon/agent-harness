
export type SpecStats = {
  requestOnlySchemas: number;
  responseSideSchemas: number;
  enumsClosed: number;
  enumsOpened: number;
  strictObjects: number;
  strippedObjects: number;
  nullableFixed: number;
};

type Json = Record<string, unknown>;
const REF_PREFIX = "#/components/schemas/";

function collectRefs(node: unknown, out: Set<string>): void {
  if (Array.isArray(node)) {
    for (const item of node) collectRefs(item, out);
  } else if (node !== null && typeof node === "object") {
    for (const [key, value] of Object.entries(node)) {
      if (key === "$ref" && typeof value === "string" && value.startsWith(REF_PREFIX)) {
        out.add(value.slice(REF_PREFIX.length));
      } else {
        collectRefs(value, out);
      }
    }
  }
}

function reachable(schemas: Json, roots: unknown[]): Set<string> {
  const seen = new Set<string>();
  const first = new Set<string>();
  for (const root of roots) collectRefs(root, first);
  const queue = [...first];
  while (queue.length > 0) {
    const name = queue.pop() as string;
    if (seen.has(name)) continue;
    seen.add(name);
    const next = new Set<string>();
    collectRefs(schemas[name], next);
    queue.push(...next);
  }
  return seen;
}

export function requestOnlySchemas(spec: Json): Set<string> {
  const schemas = (spec.components as Json).schemas as Json;
  const requests: unknown[] = [];
  const responses: unknown[] = [];
  for (const item of Object.values(spec.paths as Json)) {
    for (const operation of Object.values(item as Json)) {
      const op = operation as Json;
      if (op === null || typeof op !== "object" || op.responses === undefined) continue;
      requests.push(op.parameters ?? [], op.requestBody ?? {});
      responses.push(op.responses);
    }
  }
  const fromRequests = reachable(schemas, requests);
  const fromResponses = reachable(schemas, responses);
  return new Set([...fromRequests].filter((name) => !fromResponses.has(name)));
}

const SCALAR_TYPES = new Set(["string", "integer", "number"]);

function baseType(type: unknown): string | undefined {
  if (typeof type === "string") return SCALAR_TYPES.has(type) ? type : undefined;
  if (Array.isArray(type)) {
    const scalars = type.filter((t) => typeof t === "string" && SCALAR_TYPES.has(t));
    return scalars.length === 1 ? (scalars[0] as string) : undefined;
  }
  return undefined;
}

const OUTER_KEYS = ["description", "default", "deprecated", "example", "title"];

function wrapOuter(node: Json, extra: Json): Json {
  const inner: Json = { ...node };
  const outer: Json = {};
  for (const key of OUTER_KEYS) {
    if (key in node) {
      outer[key] = node[key];
      delete inner[key];
    }
  }
  outer.anyOf = [inner, extra];
  return outer;
}

export function prepareSpec(spec: Json): { spec: Json; stats: SpecStats } {
  const copy = JSON.parse(JSON.stringify(spec)) as Json;
  const schemas = (copy.components as Json).schemas as Json;
  const requestOnly = requestOnlySchemas(copy);
  const stats: SpecStats = {
    requestOnlySchemas: requestOnly.size,
    responseSideSchemas: Object.keys(schemas).length - requestOnly.size,
    enumsClosed: 0,
    enumsOpened: 0,
    strictObjects: 0,
    strippedObjects: 0,
    nullableFixed: 0,
  };

  const visit = (node: unknown, side: "request" | "response"): unknown => {
    if (Array.isArray(node)) return node.map((item) => visit(item, side));
    if (node === null || typeof node !== "object") return node;
    let obj: Json = {};
    for (const [key, value] of Object.entries(node)) obj[key] = visit(value, side);

    if (obj.additionalProperties === false) {
      if (side === "request") {
        stats.strictObjects += 1;
      } else {
        delete obj.additionalProperties;
        stats.strippedObjects += 1;
      }
    }

    if (Array.isArray(obj.enum)) {
      const base = baseType(obj.type);
      if (side === "response" && base !== undefined) {
        stats.enumsOpened += 1;
        obj = wrapOuter(obj, { type: base });
      } else {
        stats.enumsClosed += 1;
      }
    }

    if (obj.nullable === true) {
      delete obj.nullable;
      stats.nullableFixed += 1;
      const type = obj.type;
      if (typeof type === "string") {
        obj.type = [type, "null"];
      } else if (Array.isArray(type)) {
        if (!type.includes("null")) obj.type = [...type, "null"];
      } else {
        obj = wrapOuter(obj, { type: "null" });
      }
    } else if ("nullable" in obj) {
      delete obj.nullable;
    }
    return obj;
  };

  for (const name of Object.keys(schemas)) {
    schemas[name] = visit(schemas[name], requestOnly.has(name) ? "request" : "response");
  }
  return { spec: copy, stats };
}

export function finalizeZod(text: string): { text: string; collapsed: number } {
  let collapsed = 0;
  const out = text.replace(/\r\n/g, "\n").replaceAll(".and(z.unknown())", () => {
    collapsed += 1;
    return "";
  });
  return { text: out, collapsed };
}

export function strictObjectResolver(ctx: any): any {
  const additional = ctx.schema.additionalProperties;
  if (additional !== undefined && additional !== null && additional.type === "never") {
    return ctx.$(ctx.symbols.z).attr("strictObject").call(ctx.nodes.shape(ctx));
  }
  return ctx.nodes.base(ctx);
}
