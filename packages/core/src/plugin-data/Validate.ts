import Ajv from "ajv";
import Ajv2019 from "ajv/dist/2019";
import Ajv2020 from "ajv/dist/2020";

import type { PluginCollectionManifest } from "./Manifest";

export type PluginDataRecordError = { readonly path: string; readonly message: string };
export type PluginDataValidation = { readonly ok: true } | { readonly ok: false; readonly errors: readonly PluginDataRecordError[] };
type Check = (data: unknown) => PluginDataValidation;

/** Compiles a JSON Schema; the draft is the one `$schema` names (2020-12 when none). */
function compile(schema: Record<string, unknown>): { ok: true; check: Check } | { ok: false; message: string } {
  const declared = typeof schema.$schema === "string" ? schema.$schema : "";
  let ajv: Ajv | Ajv2019 | Ajv2020;
  const options = { strict: false, allErrors: true };
  if (declared.includes("draft-07")) {
    ajv = new Ajv(options);
  } else if (declared.includes("2019-09")) {
    ajv = new Ajv2019(options);
  } else if (declared === "" || declared.includes("2020-12")) {
    ajv = new Ajv2020(options);
  } else {
    return { ok: false, message: `unsupported $schema ${JSON.stringify(declared)}` };
  }
  try {
    const validate = ajv.compile(schema);
    return {
      ok: true,
      check: (data) =>
        validate(data)
          ? { ok: true }
          : {
              ok: false,
              errors: (validate.errors ?? []).map((e) => ({
                path: e.instancePath.split("/").filter((p) => p !== "").join("."),
                message: e.message ?? "invalid",
              })),
            },
    };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) };
  }
}

/** Whether a JSON Schema compiles. */
export function compileSchema(schema: Record<string, unknown>): { ok: true } | { ok: false; message: string } {
  const result = compile(schema);
  return result.ok ? { ok: true } : result;
}

export type SchemaValidator = {
  /** Checks `data` against the manifest's schema; the compiled check is cached per (plugin, collection, schema_version). */
  validateRecord(plugin: string, manifest: Pick<PluginCollectionManifest, "name" | "schema_version" | "schema">, data: unknown): PluginDataValidation;
};

export function createSchemaValidator(): SchemaValidator {
  const cache = new Map<string, Check>();
  return {
    validateRecord(plugin, manifest, data) {
      const key = `${plugin}\u0000${manifest.name}\u0000${manifest.schema_version}`;
      let check = cache.get(key);
      if (check === undefined) {
        const compiled = compile(manifest.schema);
        if (!compiled.ok) {
          return { ok: false, errors: [{ path: "", message: compiled.message }] };
        }
        check = compiled.check;
        cache.set(key, check);
      }
      return check(data);
    },
  };
}
