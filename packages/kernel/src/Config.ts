import { readFileSync } from "node:fs";
import { z } from "zod";

import { parseCapability } from "./Capabilities";
import { RowSource } from "./Trust";

/** Where a plugin runs. Absent means `process`. */
export const PluginIsolation = { Process: "process", Worker: "worker" } as const;
export type PluginIsolation = (typeof PluginIsolation)[keyof typeof PluginIsolation];

/** Flip to true when worker isolation is built (plan step w9); until then a `worker` row is rejected. */
export const WORKER_ISOLATION_BUILT = false;
export const WORKER_ISOLATION_NOT_BUILT_MESSAGE =
  'isolation: worker is not built yet (plan step w9, docs/specs/2026-12-18-plugin-worker-isolation-spec.md); the plugin would run in process. Remove the field or use "process".';

/**
 * One row of `config/plugins.yaml`: a plugin to mount. The module is imported by specifier (a package name, or a path
 * relative to the config's base URL), and its default export (or `apply`) is the plugin.
 */
export const PluginRowSchema = z
  .object({
    /** Unique within the file; what `mount`, `unmount`, `replace` and snapshots call it. No colon. */
    id: z
      .string()
      .min(1)
      .regex(/^[^:\s]+$/, "an id has no colon and no whitespace"),
    module: z.string().min(1),
    options: z.record(z.string(), z.unknown()).default({}),
    enabled: z.boolean().default(true),
    isolation: z.enum([PluginIsolation.Process, PluginIsolation.Worker]).optional(),
    /** Where the host got the plugin: `marketplace` or `agent`. Absent: the kernel derives the tier from the module. Set by the host, never raises trust. */
    source: z.enum([RowSource.Marketplace, RowSource.Agent]).optional(),
  })
  .strict();

/** One wire string of the operator allow list: it must parse (`contribute_tools`, `data:notes`, `fs:/work:read`). */
const CapabilityWireSchema = z.string().superRefine((wire, issues) => {
  const parsed = parseCapability(wire);
  if (!parsed.ok) {
    issues.addIssue({ code: "custom", message: `invalid capability "${wire}": ${parsed.reason}` });
  }
});

export const PluginsConfigSchema = z
  .object({
    plugins: z.array(PluginRowSchema).default([]),
    /**
     * The operator allow list, `{ <plugin id>: [capability] }`: a ceiling (a plugin with an entry gets nothing beyond it) and
     * a pre-approval (a listed capability needs no ask). The only part of this file that touches grants. A capability the
     * tier refuses stays refused.
     */
    allow: z.record(z.string(), z.array(CapabilityWireSchema)).default({}),
  })
  .strict()
  .superRefine((config, issues) => {
    const seen = new Set<string>();
    config.plugins.forEach((row, index) => {
      if (seen.has(row.id)) {
        issues.addIssue({ code: "custom", path: ["plugins", index, "id"], message: `duplicate plugin id "${row.id}"` });
      }
      seen.add(row.id);
      if (row.isolation === PluginIsolation.Worker && !WORKER_ISOLATION_BUILT) {
        issues.addIssue({ code: "custom", path: ["plugins", index, "isolation"], message: WORKER_ISOLATION_NOT_BUILT_MESSAGE });
      }
    });
  });

export type IPluginRow = z.infer<typeof PluginRowSchema>;
export type IPluginRowInput = z.input<typeof PluginRowSchema>;
export type IPluginsConfig = z.infer<typeof PluginsConfigSchema>;

/** Validate parsed data; an error names the source and the path of every problem. */
export function parsePluginsConfig(data: unknown, source = "plugins config"): IPluginsConfig {
  const result = PluginsConfigSchema.safeParse(data ?? {});
  if (!result.success) {
    const problems = result.error.issues.map((issue) => `  ${issue.path.join(".") || "(root)"}: ${issue.message}`);
    throw new Error(`invalid ${source}:\n${problems.join("\n")}`);
  }
  return result.data;
}

/** Parse YAML text (Bun's built-in parser) and validate it. */
export function parsePluginsYaml(text: string, source = "plugins config"): IPluginsConfig {
  let data: unknown;
  try {
    data = Bun.YAML.parse(text);
  } catch (error) {
    throw new Error(`invalid ${source}: not YAML (${error instanceof Error ? error.message : String(error)})`, { cause: error });
  }
  return parsePluginsConfig(data, source);
}

/** Read and validate a plugins file (default `config/plugins.yaml` under the working directory). */
export function loadPluginsConfig(path = "config/plugins.yaml"): IPluginsConfig {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    throw new Error(`cannot read plugins config ${path}: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
  return parsePluginsYaml(text, path);
}
