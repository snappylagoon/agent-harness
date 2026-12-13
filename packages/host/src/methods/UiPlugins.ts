/**
 * `ui.plugins.*` (docs/specs/UI_PLUGINS_PLAN.md, 4.1, 6.4): list, validate, install, set the status of and restore the UI plugins in the folder of installed
 * plugins (`AGENT_HARNESS_UI_PLUGINS_DIR`). The file work is `@agent-harness/plugin-ui/Store` (a pure library); this file adds what only the host has: the
 * `ui_plugin` version history and the typed answer. An install is refused before any file is written when the plugin is incompatible with this host
 * (`refusal`), unless the caller names exactly this plugin, version and host in `acceptRisk`. The `ui-plugins` plugin sees the folder change and serves it.
 */

import { AiErrorCode } from "@agent-harness/core";
import type { VersionSource } from "@agent-harness/core";
import type { IVersionRegistration } from "@agent-harness/kernel";
import { uiHostFacts } from "@agent-harness/plugin-ui/Plugins";
import { UI_PLUGINS_DIR_ENV, installPlugin, listPlugins, readPlugin, restoreSnapshot, setStatus, snapshotOf, validateFiles, validateFolder } from "@agent-harness/plugin-ui/Store";
import type { IFolderCheck } from "@agent-harness/plugin-ui/Store";
import { PluginOrigin, UiPluginStatus, uiPluginUnmetMessages } from "@agent-harness/protocol/wire";
import type { UiPluginAcceptRisk, UiPluginIncompatible } from "@agent-harness/protocol/wire";
import { SessionRefused } from "@agent-harness/sessions/services";
import { existsSync, rmSync } from "node:fs";
import { resolve } from "node:path";

import { EventType } from "@agent-harness/event-bus";
import type { IHost } from "../Host";
import { publishHostEvent } from "./Changes";
import { restoreVersionOf, versionsOf } from "./Versions";

export type UiPluginSource = { readonly path: string } | { readonly files: Readonly<Record<string, string>> };

type Entry = { readonly id: string; readonly slot: string; readonly kind: string; readonly label?: string };

export type UiPluginApplied = {
  readonly application: "applied" | "restart_required" | "failed";
  readonly nextStep?: string;
  readonly problems?: readonly string[];
};

export type UiPluginInstalled = UiPluginApplied & {
  readonly plugin?: string;
  readonly version?: string;
  readonly documentVersion?: number;
  readonly refusal?: UiPluginIncompatible;
};

export type UiPluginValidated = {
  readonly ok: boolean;
  readonly problems: readonly string[];
  readonly refusal?: UiPluginIncompatible;
  readonly plugin?: string;
  readonly version?: string;
  readonly entries: readonly Entry[];
  readonly hasModule: boolean;
};

export type UiPluginListed = {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly status: UiPluginStatus;
  readonly lastError: string | null;
  readonly refusals: readonly { readonly path: string; readonly message: string }[];
  readonly entries: readonly Entry[];
  readonly hasModule: boolean;
  /** Always `user`: an installed plugin is the person's or an agent's own. */
  readonly origin: PluginOrigin;
};

/**
 * The restore of the `ui_plugin` kind, registered by the host when it opens its history. The `ui-plugins` plugin mounts before the host provides the `versions`
 * seam (a desktop sidecar), so a registration made by the plugin at mount finds no seam; the host knows the folder and the checks, so it registers the kind itself.
 * The plugin sees the rewritten folder on its next pass and serves it.
 */
export const uiPluginVersionRegistration = (): IVersionRegistration => ({
  applier: {
    async apply(_key, content): Promise<void> {
      if (content === null) {
        throw new Error("a plugin has no tombstone to restore");
      }
      const result = restoreSnapshot(rootOf(), content, uiHostFacts());
      if (!result.ok) {
        throw new Error(result.problems.join("; "));
      }
    },
  },
});

/** Where a change came from, for the history: the transport that called. */
export type UiPluginCaller = { readonly id?: string; readonly source: Extract<VersionSource, "app" | "api" | "cli"> };

const rootOf = (): string => {
  const given = process.env[UI_PLUGINS_DIR_ENV];
  if (given === undefined || given === "") {
    throw new SessionRefused("invalid_input", `this host has no UI plugins folder (set ${UI_PLUGINS_DIR_ENV})`);
  }
  return resolve(given);
};

const entriesOf = (manifest: Readonly<Record<string, unknown>> | undefined): Entry[] =>
  (Array.isArray(manifest?.["entries"]) ? (manifest["entries"] as Record<string, unknown>[]) : []).map((entry) => ({
    id: String(entry["id"]),
    slot: String(entry["slot"]),
    kind: String(entry["kind"]),
    ...(typeof entry["label"] === "string" ? { label: entry["label"] } : {}),
  }));

/** L1 plugins are manifests; a plugin that ships a `module.js` has code (a later phase serves it). */
const hasModuleIn = (names: Iterable<string>): boolean => [...names].some((name) => name === "module.js" || name.endsWith(".mjs"));

const textOf = (value: unknown, fallback: string): string => (typeof value === "string" ? value : fallback);

/** `ui.plugins.list`. */
export function listUiPlugins(): { readonly items: readonly UiPluginListed[] } {
  const root = process.env[UI_PLUGINS_DIR_ENV];
  if (root === undefined || root === "" || !existsSync(root)) {
    return { items: [] };
  }
  return {
    items: listPlugins(resolve(root), uiHostFacts()).map((read) => {
      let names: string[] = [];
      try {
        names = Object.keys(snapshotOf(read.folder).files);
      } catch {
        // a folder that cannot be read lists with the problems readPlugin found
      }
      return {
        id: read.id,
        name: textOf(read.manifest?.["name"], read.id),
        version: textOf(read.manifest?.["version"], ""),
        status: read.status,
        lastError: read.lastError,
        refusals: read.problems.map((message) => ({ path: read.folder, message })),
        entries: entriesOf(read.manifest),
        hasModule: hasModuleIn(names),
        origin: PluginOrigin.User,
      };
    }),
  };
}

function checkOf(source: UiPluginSource): IFolderCheck {
  const facts = uiHostFacts();
  if ("path" in source) {
    return validateFolder(resolve(source.path), facts);
  }
  let id = "plugin";
  try {
    const parsed = JSON.parse(source.files["ui.plugin.json"] ?? "{}") as { id?: unknown };
    id = typeof parsed.id === "string" ? parsed.id : id;
  } catch {
    // the manifest problem is reported by the check itself
  }
  return validateFiles(source.files, { ...facts, folderName: id });
}

/** `ui.plugins.validate`: every problem, nothing written. */
export function validateUiPlugin(source: UiPluginSource): UiPluginValidated {
  const check = checkOf(source);
  const messages = [...check.problems, ...(check.unmet === null ? [] : uiPluginUnmetMessages(check.unmet))];
  return {
    ok: check.ok,
    problems: messages,
    ...(check.unmet === null ? {} : { refusal: { code: "incompatible" as const, unmet: check.unmet } }),
    ...(check.manifest === undefined ? {} : { plugin: textOf(check.manifest["id"], ""), version: textOf(check.manifest["version"], "") }),
    entries: entriesOf(check.manifest),
    hasModule: hasModuleIn(Object.keys(check.files)),
  };
}

/** Record the folder's state as the next `ui_plugin` version; the number, or undefined when the host keeps no history. */
async function recordOf(host: IHost, id: string, folder: string, caller: UiPluginCaller, note: string): Promise<number | undefined> {
  const versions = versionsOf(host);
  if (versions === null || !versions.enabled) {
    return undefined;
  }
  const recorded = await versions.recordFull("ui_plugin", id, { ...snapshotOf(folder) }, { author: caller.id ?? null, source: caller.source, note, parentVersion: versions.latestOf("ui_plugin", id) });
  return recorded.version ?? undefined;
}

/** `ui.plugins.install`: refuse before any write when incompatible, else copy, seal with the integrity, swap in and record a version. */
export async function installUiPlugin(
  host: IHost,
  input: UiPluginSource & { readonly status?: "preview" | "active"; readonly acceptRisk?: UiPluginAcceptRisk | undefined },
  caller: UiPluginCaller,
): Promise<UiPluginInstalled> {
  const root = rootOf();
  const status = input.status ?? UiPluginStatus.Preview;
  const done = installPlugin(root, "path" in input ? { folder: resolve(input.path) } : { files: input.files }, { status, acceptRisk: input.acceptRisk, host: uiHostFacts() });
  if (!done.ok) {
    return { application: "failed", problems: done.problems, ...(done.refusal === undefined ? {} : { refusal: done.refusal }) };
  }
  const documentVersion = await recordOf(host, done.id, done.folder, caller, `installed ${done.version} as ${status}`);
  await publishHostEvent(host, EventType.UiPluginInstalled, done.id, { plugin_id: done.id, version: done.version });
  return {
    application: "applied",
    plugin: done.id,
    version: done.version,
    ...(documentVersion === undefined ? {} : { documentVersion }),
    ...(status === UiPluginStatus.Preview ? { nextStep: "preview it in a window that asks for previews, then set its status to active" } : {}),
  };
}

/** `ui.plugins.set_status`: `preview`, `active` or `disabled`; an enable of a plugin that is not good for this host is refused with its problems. */
export async function setUiPluginStatus(host: IHost, input: { readonly id: string; readonly status: UiPluginStatus }, caller: UiPluginCaller): Promise<UiPluginApplied> {
  const root = rootOf();
  if (input.status === UiPluginStatus.Failed) {
    throw new SessionRefused("invalid_input", "`failed` is set by the host, not by a caller: use preview, active or disabled");
  }
  if (!existsSync(resolve(root, input.id))) {
    throw new SessionRefused("invalid_input", `no installed plugin "${input.id}"`);
  }
  if (input.status !== UiPluginStatus.Disabled) {
    const read = readPlugin(root, input.id, uiHostFacts());
    if (read.problems.length > 0) {
      return { application: "failed", problems: read.problems };
    }
  }
  setStatus(root, input.id, input.status);
  await recordOf(host, input.id, resolve(root, input.id), caller, `status ${input.status}`);
  await publishHostEvent(host, EventType.UiPluginChanged, input.id, { plugin_id: input.id, version: input.status });
  return { application: "applied" };
}

/**
 * `ui.plugins.remove`: record the plugin's state as the next `ui_plugin` version, then delete its folder. The version is the way back (`ui.plugins.restore`), so a host that
 * keeps no history refuses: there the person disables the plugin instead, which keeps its files. A tombstone is recorded after the state, so the state is never the
 * version that is current (restoring the current version is a no-op).
 */
export async function removeUiPlugin(host: IHost, input: { readonly id: string }, caller: UiPluginCaller): Promise<UiPluginApplied & { readonly documentVersion?: number }> {
  const root = rootOf();
  const folder = resolve(root, input.id);
  if (!existsSync(folder) || resolve(folder, "..") !== root) {
    throw new SessionRefused("invalid_input", `no installed plugin "${input.id}"`);
  }
  const documentVersion = await recordOf(host, input.id, folder, caller, "removed");
  if (documentVersion === undefined) {
    throw new SessionRefused("invalid_input", "this host keeps no version history, so a removed plugin could not be restored: turn it off instead");
  }
  rmSync(folder, { recursive: true, force: true });
  await versionsOf(host)?.recordFull("ui_plugin", input.id, null, { author: caller.id ?? null, source: caller.source, note: "removed", parentVersion: documentVersion });
  await publishHostEvent(host, EventType.UiPluginRemoved, input.id, { plugin_id: input.id, version: String(documentVersion) });
  return { application: "applied", documentVersion };
}

/** `ui.plugins.restore`: put version `version` back as a new version (the `ui_plugin` applier of the `ui-plugins` plugin re-runs every check). */
export async function restoreUiPlugin(host: IHost, input: { readonly id: string; readonly version: number }, caller: UiPluginCaller): Promise<UiPluginApplied> {
  try {
    await restoreVersionOf(host, { kind: "ui_plugin", key: input.id, version: String(input.version), ...(caller.id === undefined ? {} : { caller: { id: caller.id } }) });
    await publishHostEvent(host, EventType.UiPluginChanged, input.id, { plugin_id: input.id, version: String(input.version) });
    return { application: "applied" };
  } catch (error) {
    if (error instanceof SessionRefused && error.code === AiErrorCode.VersionsNotConfigured) {
      throw error;
    }
    return { application: "failed", problems: [error instanceof Error ? error.message : String(error)] };
  }
}
