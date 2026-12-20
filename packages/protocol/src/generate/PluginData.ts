import { HARNESS_PREFIX } from "../wire/Prefixes";
import { Scope } from "../Scopes";
import type { JsonSchema } from "./JsonSchema";


export type PluginDataOpenApiCollection = {
  readonly plugin: string;
  readonly name: string;
  readonly scopes: readonly string[];
  readonly api: "none" | "read" | "read_write";
  readonly schema: Readonly<Record<string, unknown>>;
  readonly schema_version: number;
};

const GENERIC = `${HARNESS_PREFIX}/plugin-data/{plugin}/{collection}`;
const GENERIC_PARAMS = new Set(["plugin", "collection"]);

type Operation = Record<string, unknown>;
type Paths = Record<string, Record<string, Operation>>;

export function pluginDataOpenApi(base: Record<string, unknown>, collections: readonly PluginDataOpenApiCollection[]): Record<string, unknown> {
  const doc = structuredClone(base) as { paths: Paths; components: { schemas: Record<string, JsonSchema> } };
  const generic = Object.entries(doc.paths).filter(([path]) => path === GENERIC || path.startsWith(`${GENERIC}/`));

  for (const one of collections) {
    if (one.api === "none") {
      continue;
    }
    const key = `${one.plugin}.${one.name}`;
    doc.components.schemas[key] = {
      type: "object",
      description: `A record of the collection \`${key}\` (schema version ${one.schema_version}; scopes: ${one.scopes.join(", ")})`,
      properties: {
        id: { type: "string" },
        version: { type: "integer" },
        data: one.schema,
        created_at: { type: ["string", "null"] },
        updated_at: { type: ["string", "null"] },
        scope_kind: { type: "string" },
        scope_id: { type: "string" },
      },
      required: ["id", "version", "data", "scope_kind", "scope_id"],
    };
    for (const [path, item] of generic) {
      const concrete: Record<string, Operation> = {};
      for (const [verb, op] of Object.entries(item)) {
        if (one.api === "read" && op["x-scope"] === Scope.PluginDataWrite) {
          continue;
        }
        const parameters = (op["parameters"] as Record<string, unknown>[]).filter((parameter) => !(parameter["in"] === "path" && GENERIC_PARAMS.has(parameter["name"] as string)));
        concrete[verb] = { ...op, operationId: `${String(op["operationId"])}_${key.replaceAll(".", "_")}`, parameters, "x-collection": key, "x-record-schema": { $ref: `#/components/schemas/${key}` } };
      }
      if (Object.keys(concrete).length > 0) {
        doc.paths[path.replace("{plugin}", one.plugin).replace("{collection}", one.name)] = concrete;
      }
    }
  }
  return doc;
}
