import { readFileSync } from "node:fs";
import { z } from "zod";

import { parseCapability } from "./Capabilities";
import { RowSource } from "./Trust";

export const PluginIsolation = { Process: "process", Worker: "worker" } as const;
export type PluginIsolation = (typeof PluginIsolation)[keyof typeof PluginIsolation];

export const WORKER_ISOLATION_BUILT = false;
export const WORKER_ISOLATION_NOT_BUILT_MESSAGE =
  'isolation: worker is not built yet (plan step w9, docs/specs/2026-12-18-plugin-worker-isolation-spec.md); the plugin would run in process. Remove the field or use "process".';

export const PluginRowSchema = z
  .object({
    id: z
      .string()
      .min(1)
      .regex(/^[^:\s]+$/, "an id has no colon and no whitespace"),
    module: z.string().min(1),
    options: z.record(z.string(), z.unknown()).default({}),
    enabled: z.boolean().default(true),
    isolation: z.enum([PluginIsolation.Process, PluginIsolation.Worker]).optional(),
    source: z.enum([RowSource.Marketplace, RowSource.Agent]).optional(),
  })
  .strict();

const CapabilityWireSchema = z.string().superRefine((wire, issues) => {
  const parsed = parseCapability(wire);
  if (!parsed.ok) {
    issues.addIssue({ code: "custom", message: `invalid capability "${wire}": ${parsed.reason}` });
  }
});

export const PluginsConfigSchema = z
  .object({
    plugins: z.array(PluginRowSchema).default([]),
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

export function parsePluginsConfig(data: unknown, source = "plugins config"): IPluginsConfig {
  const result = PluginsConfigSchema.safeParse(data ?? {});
  if (!result.success) {
    const problems = result.error.issues.map((issue) => `  ${issue.path.join(".") || "(root)"}: ${issue.message}`);
    throw new Error(`invalid ${source}:\n${problems.join("\n")}`);
  }
  return result.data;
}

export function parsePluginsYaml(text: string, source = "plugins config"): IPluginsConfig {
  let data: unknown;
  try {
    data = Bun.YAML.parse(text);
  } catch (error) {
    throw new Error(`invalid ${source}: not YAML (${error instanceof Error ? error.message : String(error)})`, { cause: error });
  }
  return parsePluginsConfig(data, source);
}

export function loadPluginsConfig(path = "config/plugins.yaml"): IPluginsConfig {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    throw new Error(`cannot read plugins config ${path}: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
  return parsePluginsYaml(text, path);
}
