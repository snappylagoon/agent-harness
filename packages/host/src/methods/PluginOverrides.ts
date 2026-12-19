/**
 * The person's overrides of the shipped plugin rows (docs/specs/PLUGINS_MANAGER_PLAN.md): which row is switched on or off against the plugins file. One small
 * JSON file (`AGENT_HARNESS_PLUGIN_OVERRIDES`, the app sets it to `<app data>/plugin-overrides.json`); a row with no entry is as shipped. The host applies the
 * file to the rows before it boots the kernel, and `plugins.set_enabled` / `plugins.reset` change it and the running row together.
 */

import { SEAM_KEYS } from "@agent-harness/kernel";
import type { IKernel, IPluginRowInput } from "@agent-harness/kernel";
import { PluginOrigin, pluginOriginOf } from "@agent-harness/protocol/wire";
import { SessionRefused } from "@agent-harness/sessions/services";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";


export const PLUGIN_OVERRIDES_ENV = "AGENT_HARNESS_PLUGIN_OVERRIDES";

export type PluginOverrideMap = Readonly<Record<string, { readonly enabled: boolean }>>;

/** The file's overrides; a missing, unreadable or malformed file is no overrides (the shipped rows run), never a failed boot. */
export function readPluginOverrides(path: string | undefined): PluginOverrideMap {
  if (path === undefined || path === "" || !existsSync(path)) {
    return {};
  }
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as { plugins?: Record<string, { enabled?: unknown }> };
    const found: Record<string, { enabled: boolean }> = {};
    for (const [id, value] of Object.entries(parsed.plugins ?? {})) {
      if (typeof value?.enabled === "boolean") {
        found[id] = { enabled: value.enabled };
      }
    }
    if (found["task-board"] === undefined && (found["issues"] !== undefined || found["issue-gate"] !== undefined)) {
      const enabled = (found["issues"]?.enabled ?? true) && (found["issue-gate"]?.enabled ?? true);
      found["task-board"] = { enabled };
    }
    return found;
  } catch {
    return {};
  }
}

/** The rows with the person's `enabled` applied. */
export const rowsWithPluginOverrides = (rows: readonly IPluginRowInput[], overrides: PluginOverrideMap): readonly IPluginRowInput[] =>
  rows.map((row) => (overrides[row.id] === undefined ? row : { ...row, enabled: overrides[row.id]!.enabled }));

/** The overrides of one host: the file, and what each row ships with (the file is applied before the kernel boots, so the kernel no longer knows). */
export class PluginOverrides {
  private readonly shipped = new Map<string, boolean>();

  constructor(readonly path: string | undefined, shippedRows: readonly IPluginRowInput[] = []) {
    for (const row of shippedRows) {
      this.shipped.set(row.id, row.enabled ?? true);
    }
  }

  /** What a row ships with: the plugins file's value, or (a kernel the host was given) what it first showed. */
  shippedEnabled(kernel: IKernel, id: string): boolean {
    if (!this.shipped.has(id)) {
      this.shipped.set(id, kernel.snapshot().plugins.find((plugin) => plugin.id === id)?.enabled ?? true);
    }
    return this.shipped.get(id)!;
  }

  current(): PluginOverrideMap {
    return readPluginOverrides(this.path);
  }

  write(next: PluginOverrideMap): void {
    if (this.path === undefined || this.path === "") {
      throw new SessionRefused("invalid_input", `this host keeps no plugin overrides (set ${PLUGIN_OVERRIDES_ENV})`);
    }
    mkdirSync(dirname(this.path), { recursive: true });
    writeFileSync(this.path, `${JSON.stringify({ version: 1, plugins: next }, null, 2)}\n`);
  }
}

/** Whether a row provides a seam: turning it off would stop the host. */
export const providesSeam = (provides: readonly string[]): boolean => provides.some((key) => (SEAM_KEYS as readonly string[]).includes(key));

/** The origin of a shipped row. */
export const originOfRow = (shippedEnabled: boolean, override: boolean | undefined): PluginOrigin => pluginOriginOf({ kind: "shipped", shippedEnabled, overrideEnabled: override });
