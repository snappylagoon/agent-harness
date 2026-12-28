import type { UiPluginStatus } from "@agent-harness/plugin-sdk";
import { getUiBindings } from "./HostBindings";
import { LastGoodPhase, LastGoodSet, definePlugin, watchFiles, PluginCapability } from "@agent-harness/plugin-sdk";
import { existsSync, mkdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

import type { IUiRefusal } from "./Directory";
import { UI_PLUGINS_DIR_ENV, followAlways, listPlugins, moduleHashOf, restoreSnapshot, safeMode } from "./Store";
import type { IHostFacts, IPluginRead } from "./Store";

export interface IUiPluginsOptions {
  readonly directory?: string;
  readonly create?: boolean;
  readonly watch?: boolean;
  readonly hostVersion?: string;
}

const FALLBACK_HOST_VERSION = "0.1.0";

export const uiHostFacts = (version?: string): IHostFacts => ({ hostContract: getUiBindings().UI_CONTRACT, hostVersion: version ?? process.env["AGENT_HARNESS_VERSION"] ?? FALLBACK_HOST_VERSION });

interface ILoaded {
  readonly status: UiPluginStatus;
  readonly entries: readonly { readonly id: string; readonly manifest: Readonly<Record<string, unknown>>; readonly module?: { readonly plugin: string; readonly file: string; readonly css?: string; readonly scope?: readonly string[]; readonly hash: string } }[];
}

type IRefusal = IUiRefusal;

const reason = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export default definePlugin<IUiPluginsOptions>({
  name: "ui-plugins",
  inject: ["ui"],
  capabilities: [PluginCapability.ContributeUi],
  apply(ctx, options) {
    if (safeMode()) {
      return;
    }
    const given = options.directory ?? process.env[UI_PLUGINS_DIR_ENV];
    if (given === undefined || given === "") {
      return;
    }
    const root = resolve(given);
    if (options.create === true) {
      mkdirSync(root, { recursive: true });
    }
    if (!existsSync(root) || !statSync(root).isDirectory()) {
      throw new Error(`ui plugins directory "${root}" does not exist`);
    }
    const host = uiHostFacts(options.hostVersion);
    const announce = (refusal: IRefusal): void => {
      console.warn(`ui plugin refused: ${refusal.message}`);
      ctx.emit("ui/refused", refusal);
    };
    const plugins = new LastGoodSet<string, ILoaded, IRefusal>({ announce, same: (held, next) => JSON.stringify(held) === JSON.stringify(next) });
    const registered = new Map<string, { readonly value: ILoaded; readonly removers: (() => void)[] }>();

    const loadedOf = (read: IPluginRead): ILoaded => {
      const entries = Array.isArray(read.manifest?.["entries"]) ? (read.manifest["entries"] as Record<string, unknown>[]) : [];
      return {
        status: read.status,
        entries: entries.map(({ id, ...manifest }) => {
          const file = manifest["kind"] === "module" ? manifest["entry"] : undefined;
          const css = manifest["css"];
          const requires = manifest["requires"];
          const declared = typeof requires === "object" && requires !== null ? (requires as Record<string, unknown>)["scope"] : undefined;
          const scope = Array.isArray(declared) ? declared.filter((name): name is string => typeof name === "string") : [];
          return {
            id: String(id),
            manifest,
            ...(typeof file === "string" ? { module: { plugin: read.id, file, ...(typeof css === "string" ? { css } : {}), ...(scope.length > 0 ? { scope } : {}), hash: existsSync(join(read.folder, ...file.split("/"))) ? moduleHashOf(join(read.folder, ...file.split("/"))) : "0000000000000000" } } : {}),
          };
        }),
      };
    };

    const sync = (): void => {
      const good = new Map<string, ILoaded>();
      const refused = new Map<string, IRefusal>();
      for (const read of listPlugins(root, host)) {
        if (read.problems.length > 0 && read.status !== getUiBindings().UiPluginStatus.Disabled) {
          refused.set(read.id, { path: read.folder, message: `plugin "${read.id}": ${read.problems.join("; ")}` });
        } else if (read.manifest !== undefined) {
          good.set(read.id, loadedOf(read));
        }
      }
      const state = plugins.read({ good, refused });
      ctx.ui.setRefusals(ctx, [...refused.values()]);
      const serving: ReadonlyMap<string, ILoaded> = state.phase === LastGoodPhase.Loading ? new Map() : state.good;
      for (const id of [...registered.keys()].filter((key) => registered.get(key)?.value !== serving.get(key))) {
        registered.get(id)?.removers.forEach((remove) => remove());
        registered.delete(id);
      }
      for (const [id, value] of serving) {
        if (registered.has(id)) {
          continue;
        }
        const removers: (() => void)[] = [];
        if (value.status === getUiBindings().UiPluginStatus.Active || value.status === getUiBindings().UiPluginStatus.Preview) {
          const status = value.status;
          for (const entry of value.entries) {
            try {
              removers.push(ctx.ui.register(entry.id, { manifest: entry.manifest, origin: "user", status, ...(entry.module === undefined ? {} : { module: entry.module }) }, ctx));
            } catch (error) {
              announce({ path: id, message: `plugin "${id}": ${reason(error)}` });
            }
          }
        }
        registered.set(id, { value, removers });
      }
    };

    try {
      ctx.get("versions")?.register("ui_plugin", {
        applier: {
          async apply(_key: string, content: Readonly<Record<string, unknown>> | null): Promise<void> {
            if (content === null) {
              throw new Error("a plugin has no tombstone to restore");
            }
            const result = restoreSnapshot(root, content, host);
            if (!result.ok) {
              throw new Error(result.problems.join("; "));
            }
            sync();
          },
        },
      });
    } catch (error) {
      console.warn(`ui plugin history could not register its restore: ${reason(error)}`);
    }

    if (options.watch === true) {
      followAlways(ctx, [root], sync);
    } else {
      watchFiles(ctx, [root], sync);
    }
    sync();
  },
});
