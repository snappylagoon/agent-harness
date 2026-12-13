import { readFileSync } from "node:fs";
import { join } from "node:path";

// Shared by the OpenRouter guard and the spec-example test: where the vendored files are, and the generated schemas by spec name.

export const PACKAGE_DIR = join(import.meta.dir, "..", "..", "packages", "openrouter");
export const SPEC_FILE = join(PACKAGE_DIR, "spec", "openapi.pruned.json");
export const META_FILE = join(PACKAGE_DIR, "spec", "openapi.pruned.meta.json");

type Json = Record<string, any>;

export const readSpec = (): Json => JSON.parse(readFileSync(SPEC_FILE, "utf8"));
export const readMeta = (): Json => JSON.parse(readFileSync(META_FILE, "utf8"));

export type Schema = {
  safeParse(value: unknown): { success: boolean; data?: any };
  shape?: Record<string, Schema>;
};

export const generated: Record<string, any> = await import("../../packages/openrouter/src/index");

// The generated exports are `z<Name>` in PascalCase; a spec name with an underscore or another case folds to the same key.
const fold = (name: string): string => name.replace(/_/g, "").toLowerCase();
const byFolded = new Map(Object.keys(generated).map((key) => [fold(key), key]));

/** The generated zod schema of a spec schema name (or of `<OperationId>Body` / `<OperationId>Response`), or undefined. */
export function schemaOf(name: string): Schema | undefined {
  const key = byFolded.get(fold(`z${name}`)) ?? byFolded.get(fold(name));
  return key === undefined ? undefined : generated[key];
}
