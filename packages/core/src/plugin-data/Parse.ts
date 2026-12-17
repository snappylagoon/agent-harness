import { PluginCollectionManifestSchema, type PluginCollectionManifest } from "./Manifest";
import { checkTableName, isValidCollectionName } from "./NameRules";
import { PluginDataFieldType, PluginDataTier, isKnownScope } from "./Names";
import { compileSchema } from "./Validate";

/** One thing wrong with a manifest: the path of the key (`scopes[1]`, empty for the whole manifest) and why. */
export type PluginDataManifestError = { readonly path: string; readonly message: string };
export type PluginDataParseResult =
  | { readonly ok: true; readonly manifest: PluginCollectionManifest }
  | { readonly ok: false; readonly errors: readonly PluginDataManifestError[] };

const dotted = (parts: readonly (string | number | symbol)[]): string =>
  parts.reduce<string>((out, part) => (typeof part === "number" ? `${out}[${part}]` : `${out}${out === "" ? "" : "."}${String(part)}`), "");

/** Checks a raw manifest of the plugin `plugin`. Never throws. */
export function parsePluginCollection(raw: unknown, plugin: string): PluginDataParseResult {
  const parsed = PluginCollectionManifestSchema.safeParse(raw);
  if (!parsed.success) {
    return { ok: false, errors: parsed.error.issues.map((issue) => ({ path: dotted(issue.path), message: issue.message })) };
  }
  const manifest = parsed.data;
  const errors: PluginDataManifestError[] = [];
  const add = (path: string, message: string): void => void errors.push({ path, message });

  if (!isValidCollectionName(manifest.name)) {
    add("name", "use lowercase words with single hyphens");
  } else {
    const table = checkTableName(plugin, manifest.name);
    if (!table.ok) {
      add("name", table.message);
    }
  }
  const seen = new Set<string>();
  manifest.scopes.forEach((scope, index) => {
    if (!isKnownScope(scope)) {
      add(`scopes[${index}]`, `unknown scope ${JSON.stringify(scope)}`);
    } else if (seen.has(scope)) {
      add(`scopes[${index}]`, `duplicate scope ${JSON.stringify(scope)}`);
    }
    seen.add(scope);
  });
  if (manifest.tier === PluginDataTier.Table && manifest.fields === undefined) {
    add("fields", "the table tier needs fields");
  }
  const compiled = compileSchema(manifest.schema);
  if (!compiled.ok) {
    add("schema", compiled.message);
  }
  const typeOf = (field: string): string | undefined => manifest.fields?.[field]?.type;
  if (manifest.vector !== undefined) {
    if (typeOf(manifest.vector.field) !== PluginDataFieldType.Vector) {
      add("vector.field", `${JSON.stringify(manifest.vector.field)} is not a declared field of type vector`);
    }
    if (manifest.vector.from !== "" && typeOf(manifest.vector.from) === undefined) {
      add("vector.from", `${JSON.stringify(manifest.vector.from)} is not a declared field`);
    }
  }
  if (manifest.file !== undefined && !Object.values(manifest.fields ?? {}).some((f) => f.type === PluginDataFieldType.File)) {
    add("file", "needs a declared field of type file");
  }
  return errors.length > 0 ? { ok: false, errors } : { ok: true, manifest };
}
