import { isAbsolute, join, resolve } from "node:path";

export const ISOLATED_BUILD_ENV = "AGENT_HARNESS_ISOLATED_BUILD_DIR";
export function isolatedBuildDirectory(env: Record<string, string | undefined> = process.env): string | undefined {
  const value = env[ISOLATED_BUILD_ENV];
  if (value === undefined) return undefined;
  if (!isAbsolute(value)) throw new Error("isolated_desktop_build_requires_absolute_directory");
  return resolve(value);
}

// Resolve only generated i18n modules from their owning source package.
export function isolatedCatalogModule(source: string, importer: string | undefined, root: string, output: string | undefined): string | undefined {
  if (!output || !importer) return undefined;
  const match = /^\.\/generated\/(en|en-XA|Types)(?:\.ts)?$/.exec(source);
  const owner = join(root, "packages/i18n/src").replaceAll("\\", "/") + "/";
  const normalize = (value: string) => process.platform === "win32" ? value.toLowerCase() : value;
  if (!match || !normalize(importer.replaceAll("\\", "/")).startsWith(normalize(owner))) return undefined;
  return join(output, "i18n/src/generated", `${match[1]}.ts`);
}
