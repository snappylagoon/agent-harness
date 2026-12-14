import type { IPluginRowInput } from "@agent-harness/kernel";
import { createStoredBus, openStorage, databaseOf, PACKAGES } from "@agent-harness/storage";
import type { IStorage, StoredBus } from "@agent-harness/storage";
import { createHost } from "../Host";
import type { HostOptions, IHost } from "../Host";
import { PLUGIN_OVERRIDES_ENV } from "../methods/PluginOverrides";

/** Already resolved installed configuration; not a public job input or authority override. */
export type SelfEditRuntimeOptions = Omit<HostOptions, "kernel" | "plugins" | "modules" | "previousWorker" | "loops"> & {
  readonly plugins: readonly IPluginRowInput[];
  readonly modules: Readonly<Record<string, object>>;
};

export interface SelfEditRuntime {
  readonly host: IHost;
  readonly validationStorage: IStorage;
  readonly observerStorage: IStorage;
  readonly bus: StoredBus;
  /** Caller first closes its observation subscription; closing never proves native process exit. */
  close(): Promise<void>;
}

/** Serverless boot over the existing installed Host, registry/session-agent and stored-bus owners.
 * No Host.start: this process runs only the explicitly claimed Source invocation.
 * Each long-lived reader has a different connection from the parent journal and bus.
 */
export async function createSelfEditRuntime(input: SelfEditRuntimeOptions): Promise<SelfEditRuntime> {
  const { modules, ...captured } = input;
  let options: SelfEditRuntimeOptions;
  try { options = { ...structuredClone(captured), modules: Object.freeze({ ...modules }) }; }
  catch { throw new Error("self_edit_runtime_configuration_not_serializable"); }
  if (input.pluginOverrides || process.env[PLUGIN_OVERRIDES_ENV]) throw new Error("self_edit_runtime_requires_resolved_plugins");
  const storageRows = options.plugins.filter(row => row.module === "@agent-harness/plugin-storage/Storage" && row.enabled !== false);
  const url = storageRows.length === 1 ? storageRows[0]!.options?.["url"] : undefined;
  if (typeof url !== "string" || !/^(?:libsql|sqlite|file):.+/.test(url)) throw new Error("self_edit_runtime_storage_scope_invalid");
  if (!Object.hasOwn(options.modules, PACKAGES[databaseOf(url)]!)) throw new Error("self_edit_runtime_driver_not_installed");
  let host: IHost | undefined, validation: IStorage | undefined, events: IStorage | undefined, observer: IStorage | undefined, bus: StoredBus | undefined;
  let closing: Promise<void> | undefined;
  const close = () => closing ??= (async () => {
    // Attempt every owner even if one disposal fails; no forgotten native/database consumer.
    let failed = false;
    for (const dispose of [() => bus?.close(), () => host?.dispose(), () => observer?.close(), () => validation?.close(), () => events?.close()]) {
      try { await dispose(); } catch { failed = true; }
    }
    if (failed) throw new Error("self_edit_runtime_close_unconfirmed");
  })();
  try {
    host = await createHost({ ...options, pluginOverrides: "", loops: { turns: false, recovery: false, embedding: false, files: false } });
    validation = await openStorage(url, { modules: options.modules });
    events = await openStorage(url, { modules: options.modules });
    observer = await openStorage(url, { modules: options.modules });
    bus = await createStoredBus(events);
    return Object.freeze({ host, validationStorage: validation, observerStorage: observer, bus, close });
  } catch {
    await close();
    throw new Error("self_edit_runtime_open_unconfirmed");
  }
}
