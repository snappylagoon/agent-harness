
import { AiErrorCode } from "@agent-harness/core";
import type { IKernel, IPluginRowInput } from "@agent-harness/kernel";
import { PluginTrust, RowSource } from "@agent-harness/kernel";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  CommunityEvent,
  CommunityFlow,
  CommunityState,
  COMMUNITY_MARKETPLACE,
  EngineInstaller,
  EngineStatus,
  MarketplaceKind,
  MarketplaceStore,
  Scope,
  communityActions,
  communitySpec,
  initialCommunityState,
  reduceCommunity,
} from "@agent-harness/plugin-marketplace";
import type { CommunityStateValue, EngineOutcome, ICommunityEntry, IEngineChange, IEngineInspected, IEngineInstaller, IInstalled, IMarketplaceDone } from "@agent-harness/plugin-marketplace";

import { PluginAuditKind } from "../PluginAudit";
import type { PluginAudit } from "../PluginAudit";
import { CommunityGate, CommunityGateStore, communityGatePath } from "./CommunityGate";
import { MARKETPLACE_NOT_CONFIGURED, MarketplaceRefused, spellRefusal } from "./Marketplace";

export { CommunityGate };

const CATALOGUE_TTL_MS = 5 * 60 * 1000;

const COMMUNITY_SUFFIX = `@${COMMUNITY_MARKETPLACE}`;

export class CommunityRuntime {
  readonly gate: CommunityGateStore;
  readonly states = new Map<string, CommunityStateValue>();
  private cached: { readonly source: string; readonly at: number; readonly entries: readonly ICommunityEntry[] } | undefined;

  constructor(
    overridesPath: string | undefined,
    readonly catalogueSource?: string,
  ) {
    this.gate = new CommunityGateStore(communityGatePath(overridesPath));
  }

  async readCatalogue(read: (source: string) => Promise<readonly ICommunityEntry[]>, refresh: boolean): Promise<readonly ICommunityEntry[]> {
    if (this.catalogueSource === undefined) {
      return [];
    }
    if (!refresh && this.cached !== undefined && this.cached.source === this.catalogueSource && Date.now() - this.cached.at < CATALOGUE_TTL_MS) {
      return this.cached.entries;
    }
    const source = this.catalogueSource;
    const entries = await read(source);
    this.cached = { source, at: Date.now(), entries };
    return entries;
  }
}

export type CommunityHost = {
  readonly kernel: IKernel;
  readonly community: CommunityRuntime;
  readonly pluginAudit: PluginAudit;
  /** The host version checked against a plugin artifact's min_host_version before activation. */
  readonly hostVersion?: string;
};

/** The shipping host version: the root package version, overridable by AGENT_HARNESS_VERSION. */
export function runtimeHostVersion(): string | undefined {
  const given = process.env["AGENT_HARNESS_VERSION"];
  if (given !== undefined && given.trim() !== "") {
    return given.trim();
  }
  for (const candidate of [join(import.meta.dir, "..", "package.json"), join(import.meta.dir, "..", "..", "package.json")]) {
    if (!existsSync(candidate)) {
      continue;
    }
    try {
      const version = (JSON.parse(readFileSync(candidate, "utf8")) as { version?: unknown }).version;
      if (typeof version === "string" && version.length > 0) {
        return version;
      }
    } catch {
    }
  }
  return undefined;
}

const refusal = (code: string, message: string, detail: Record<string, unknown> = {}): MarketplaceRefused => new MarketplaceRefused(code, message, detail);

export const isCommunityRef = (host: Pick<CommunityHost, "kernel">, ref: string): boolean => {
  if (!ref.endsWith(COMMUNITY_SUFFIX)) {
    return false;
  }
  const store = storeOf(host, false);
  return store !== undefined && store.listEngine().some((one) => one.spec === ref);
};

const idOfRef = (ref: string): string => ref.slice(0, ref.length - COMMUNITY_SUFFIX.length);

function storeOf(host: Pick<CommunityHost, "kernel">, required: false): MarketplaceStore | undefined;
function storeOf(host: Pick<CommunityHost, "kernel">, required?: true): MarketplaceStore;
function storeOf(host: Pick<CommunityHost, "kernel">, required = true): MarketplaceStore | undefined {
  let store: MarketplaceStore | undefined;
  try {
    store = (host.kernel.root as { marketplace?: { store?: MarketplaceStore } }).marketplace?.store;
  } catch {
    store = undefined;
  }
  if (store === undefined && required) {
    throw refusal(MARKETPLACE_NOT_CONFIGURED, "this host mounts no marketplace: add the `marketplace` and `bundles` rows to the plugins file (docs/MARKETPLACE.md)");
  }
  return store;
}

const installerOf = (store: MarketplaceStore): IEngineInstaller => new EngineInstaller(store);


const rowOf = (one: IInstalled): IPluginRowInput => ({ id: idOfRef(one.spec), module: one.entry ?? "", source: RowSource.Marketplace, options: {}, enabled: true });

const mayMount = (host: CommunityHost): boolean => host.community.gate.get() === CommunityGate.Allowed && !host.kernel.safeMode() && !host.kernel.globalKill();

const marketplaceModule = (module: string): boolean =>
  module.endsWith("plugin-marketplace/Marketplace")
  || module.endsWith("plugin-marketplace/src/Marketplace")
  || module.endsWith("plugin-marketplace/src/Marketplace.ts")
  || /(?:^|[\\/])plugins[\\/]marketplace[\\/]src[\\/]Marketplace(?:\.ts)?$/.test(module);

export function marketplaceRows(shipped: readonly IPluginRowInput[], gate: CommunityGateStore, safeMode: boolean): readonly IPluginRowInput[] {
  if (safeMode || gate.get() !== CommunityGate.Allowed) {
    return [];
  }
  const taken = new Set(shipped.map((row) => row.id));
  const stateDir = shipped.find((row) => marketplaceModule(row.module))?.options?.["stateDir"];
  if (typeof stateDir !== "string") {
    return [];
  }
  try {
    return new MarketplaceStore({ stateDir })
      .listEngine()
      .filter((one) => one.enabled && one.present && !taken.has(idOfRef(one.spec)))
      .map(rowOf);
  } catch {
    return [];
  }
}

export async function syncCommunity(host: CommunityHost, remount: readonly string[] = []): Promise<void> {
  const store = storeOf(host, false);
  if (store === undefined) {
    return;
  }
  const allowed = mayMount(host);
  const live = new Map(host.kernel.snapshot().plugins.map((plugin) => [plugin.id, plugin]));
  for (const one of store.listEngine()) {
    const id = idOfRef(one.spec);
    const present = live.get(id);
    if (present !== undefined && present.trust !== PluginTrust.Marketplace) {
      continue;
    }
    const wanted = allowed && one.enabled && one.present;
    if (wanted && present === undefined) {
      await host.kernel.mount(rowOf(one));
    } else if (wanted && remount.includes(id)) {
      await host.kernel.replace(id, { module: one.entry ?? "" });
    } else if (!wanted && present !== undefined) {
      await host.kernel.unmount(id);
    }
  }
}

const mountedPlugin = (host: CommunityHost, id: string) => host.kernel.snapshot().plugins.find((plugin) => plugin.id === id);

/**
 * Replace a mounted community plugin and only keep the replacement when its new module is active.
 * On failure the previous module is remounted; the caller restores the old install record and cache.
 */
async function replaceCommunityPlugin(host: CommunityHost, id: string, nextEntry: string, previousEntry: string): Promise<{ readonly ok: true } | { readonly ok: false; readonly error: string }> {
  const before = mountedPlugin(host, id);
  if (before === undefined) {
    return { ok: true };
  }
  try {
    await host.kernel.replace(id, { module: nextEntry });
  } catch (error) {
    await restorePrevious(host, id, previousEntry);
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
  const after = mountedPlugin(host, id);
  if (after !== undefined && after.status === before.status) {
    return { ok: true };
  }
  const detail = after?.error ?? "the replacement plugin did not become active";
  await restorePrevious(host, id, previousEntry);
  return { ok: false, error: detail };
}

async function restorePrevious(host: CommunityHost, id: string, previousEntry: string): Promise<void> {
  try {
    const present = mountedPlugin(host, id);
    if (present === undefined) {
      await host.kernel.mount({ id, module: previousEntry, source: RowSource.Marketplace, options: {}, enabled: true });
    } else {
      await host.kernel.replace(id, { module: previousEntry });
    }
  } catch {
  }
}


export interface ICommunityGateSet {
  readonly gate: CommunityGate;
}

export const getCommunityGate = (host: Pick<CommunityHost, "community">): ICommunityGateSet => ({ gate: host.community.gate.get() });

export async function setCommunityGate(host: CommunityHost, gate: CommunityGate, actor: string): Promise<ICommunityGateSet> {
  host.community.gate.set(gate);
  host.pluginAudit.record({ plugin: "", capability: "", tier: "", codeHash: "", actor, kind: PluginAuditKind.CommunityGate });
  await syncCommunity(host);
  return { gate };
}

function requireAllowed(host: CommunityHost): void {
  if (host.community.gate.get() !== CommunityGate.Allowed) {
    throw refusal(AiErrorCode.CommunityRestricted, "community plugins are restricted: allow them first (plugins.community_gate.set)");
  }
}


const recordOf = (store: MarketplaceStore, id: string): IInstalled | undefined => store.listEngine().find((one) => one.spec === communitySpec(id));

function stateOf(host: CommunityHost, store: MarketplaceStore, id: string): CommunityStateValue {
  const held = host.community.states.get(id);
  const record = recordOf(store, id);
  if (record === undefined) {
    return held !== undefined && held.state !== CommunityState.UpdateAvailable ? held : initialCommunityState;
  }
  if (held?.state === CommunityState.UpdateAvailable) {
    return { state: CommunityState.UpdateAvailable, enabled: record.enabled };
  }
  if (held !== undefined && held.state !== CommunityState.Enabled && held.state !== CommunityState.InstalledDisabled) {
    return held;
  }
  return record.enabled ? { state: CommunityState.Enabled } : { state: CommunityState.InstalledDisabled };
}

function keep(host: CommunityHost, id: string, value: CommunityStateValue): CommunityStateValue {
  if (value.state === CommunityState.Available || value.state === CommunityState.Enabled || value.state === CommunityState.InstalledDisabled) {
    host.community.states.delete(id);
  } else {
    host.community.states.set(id, value);
  }
  return value;
}

type Plain = Exclude<CommunityEvent, typeof CommunityEvent.Fail>;

const run = (value: CommunityStateValue, ...events: readonly Plain[]): CommunityStateValue => events.reduce<CommunityStateValue>((now, event) => reduceCommunity(now, { event }), value);

export interface INeedsTrust {
  readonly version: string;
  readonly repo: string;
  readonly sha256: string;
  readonly capabilities: readonly string[];
  readonly hashChanged: boolean;
  readonly capabilitiesChanged: boolean;
}

export interface ICommunityDone {
  readonly id: string;
  readonly state: CommunityState;
  readonly actions: readonly string[];
  readonly changed: boolean;
  readonly message: string;
  readonly needsTrust: INeedsTrust | null;
}

function doneOf(id: string, value: CommunityStateValue, message: string, changed: boolean, needsTrust: INeedsTrust | null = null): ICommunityDone {
  return { id, state: value.state, actions: communityActions(value), changed, message, needsTrust };
}

const needsTrustOf = (inspected: IEngineInspected, change: IEngineChange): INeedsTrust => ({
  version: inspected.version,
  repo: inspected.repo,
  sha256: inspected.sha256,
  capabilities: inspected.capabilities,
  hashChanged: change.hashChanged,
  capabilitiesChanged: change.capabilitiesChanged,
});


export interface ICommunityListed {
  readonly id: string;
  readonly title: string;
  readonly author: string;
  readonly description: string;
  readonly repo: string;
  readonly category: string;
  readonly installed: boolean;
  readonly updateAvailable: boolean;
  readonly version: string | null;
  readonly enabled: boolean;
  readonly state: CommunityState;
  readonly actions: readonly string[];
}

export interface ICommunityCatalogue {
  readonly gate: CommunityGate;
  readonly items: readonly ICommunityListed[];
}

const entriesOf = async (host: CommunityHost, store: MarketplaceStore, refresh = false): Promise<readonly ICommunityEntry[]> => {
  try {
    return await host.community.readCatalogue((source) => installerOf(store).catalogue(source), refresh);
  } catch (error) {
    return spellRefusal(error);
  }
};

async function entryOf(host: CommunityHost, store: MarketplaceStore, id: string): Promise<ICommunityEntry> {
  const entry = (await entriesOf(host, store)).find((one) => one.id === id);
  if (entry === undefined) {
    throw refusal("marketplace_not_found", `"${id}" is not in the community catalogue`, { id });
  }
  return entry;
}

export async function listCommunity(host: CommunityHost, input: { readonly query?: string } = {}): Promise<ICommunityCatalogue> {
  const store = storeOf(host);
  const needle = (input.query ?? "").trim().toLowerCase();
  const items = (await entriesOf(host, store))
    .filter((entry) => needle === "" || [entry.id, entry.title, entry.author, entry.description, entry.category].some((text) => text.toLowerCase().includes(needle)))
    .map((entry): ICommunityListed => {
      const record = recordOf(store, entry.id);
      const value = stateOf(host, store, entry.id);
      return {
        id: entry.id,
        title: entry.title,
        author: entry.author,
        description: entry.description,
        repo: entry.repo,
        category: entry.category,
        installed: record !== undefined,
        updateAvailable: value.state === CommunityState.UpdateAvailable,
        version: record?.version ?? null,
        enabled: record?.enabled === true,
        state: value.state,
        actions: communityActions(value),
      };
    });
  return { gate: host.community.gate.get(), items };
}

export interface ICommunityInspected extends IEngineInspected {
  readonly state: CommunityState;
}

export async function inspectCommunity(host: CommunityHost, input: { readonly id: string; readonly version?: string }): Promise<ICommunityInspected> {
  const store = storeOf(host);
  const entry = await entryOf(host, store, input.id);
  try {
    const inspected = await installerOf(store).inspect(entry.repo, input.version, input.id);
    return { ...inspected, state: stateOf(host, store, input.id).state };
  } catch (error) {
    return spellRefusal(error);
  }
}

function requireFreeId(host: CommunityHost, id: string): void {
  const taken = host.kernel.snapshot().plugins.find((plugin) => plugin.id === id);
  if (taken !== undefined && taken.trust !== PluginTrust.Marketplace) {
    throw refusal(AiErrorCode.InvalidInput, `a plugin named "${id}" already exists`, { id });
  }
}

async function settle(host: CommunityHost, store: MarketplaceStore, id: string, started: CommunityStateValue, flow: CommunityFlow, outcome: EngineOutcome, previous?: IInstalled): Promise<ICommunityDone> {
  if (outcome.status === EngineStatus.NeedsApproval) {
    const back = keep(host, id, run(started, CommunityEvent.Downloaded, CommunityEvent.Declined));
    return doneOf(id, back, `${id} ${outcome.inspected.version} needs your approval`, false, needsTrustOf(outcome.inspected, outcome.change));
  }
  if (outcome.status === EngineStatus.UpToDate) {
    host.community.states.delete(id);
    return doneOf(id, stateOf(host, store, id), `${id} is up to date`, false);
  }
  if (flow === CommunityFlow.Update) {
    const replaced = previous === undefined
      ? { ok: true as const }
      : await replaceCommunityPlugin(host, id, outcome.entry, previous.entry ?? "");
    if (!replaced.ok) {
      outcome.rollback?.();
      keep(host, id, reduceCommunity(started, { event: CommunityEvent.Fail, reason: replaced.error }));
      throw refusal("marketplace_update_failed", `${id} ${outcome.inspected.version} could not replace ${previous?.version ?? "the installed version"}: ${replaced.error}`, { id });
    }
    if (previous === undefined) {
      await syncCommunity(host, [id]);
    }
    installerOf(store).commit(id);
  } else if (installerOf(store).listEngine().some((one) => one.spec === communitySpec(id))) {
    installerOf(store).commit(id);
  }
  const now = keep(host, id, run(started, CommunityEvent.Downloaded, CommunityEvent.Approved));
  return doneOf(id, now, `${flow === CommunityFlow.Update ? "Updated" : "Installed"} ${id} ${outcome.inspected.version}`, true);
}

async function download(host: CommunityHost, store: MarketplaceStore, id: string, started: CommunityStateValue, flow: CommunityFlow, work: () => Promise<EngineOutcome>, previous?: IInstalled): Promise<ICommunityDone> {
  keep(host, id, started);
  let outcome: EngineOutcome;
  try {
    outcome = await work();
  } catch (error) {
    keep(host, id, reduceCommunity(started, { event: CommunityEvent.Fail, reason: error instanceof Error ? error.message : String(error) }));
    return spellRefusal(error);
  }
  try {
    return await settle(host, store, id, started, flow, outcome, previous);
  } catch (error) {
    keep(host, id, reduceCommunity(started, { event: CommunityEvent.Fail, reason: error instanceof Error ? error.message : String(error) }));
    return spellRefusal(error);
  }
}

const begin = (held: CommunityStateValue, event: Plain): CommunityStateValue => (held.state === CommunityState.Failed ? reduceCommunity(held, { event: CommunityEvent.Retry }) : reduceCommunity(held, { event }));

export async function installCommunity(host: CommunityHost, input: { readonly id: string; readonly version?: string; readonly sha256?: string; readonly trusted?: boolean }): Promise<ICommunityDone> {
  const store = storeOf(host);
  requireAllowed(host);
  const entry = await entryOf(host, store, input.id);
  requireFreeId(host, input.id);
  const current = stateOf(host, store, input.id);
  const started = begin(current, CommunityEvent.Install);
  if (started.state !== CommunityState.Downloading || started.flow !== CommunityFlow.Install) {
    return doneOf(input.id, current, `${input.id} is ${current.state}: nothing to install`, false);
  }
  const installer = installerOf(store);
  const hostVersion = host.hostVersion ?? runtimeHostVersion();
  return await download(host, store, input.id, started, CommunityFlow.Install, () =>
    installer.install(entry.repo, { expectedId: input.id, ...(input.version === undefined ? {} : { version: input.version }), ...(input.sha256 === undefined ? {} : { expectedSha256: input.sha256 }), ...(input.trusted === true ? { trusted: true } : {}), ...(hostVersion === undefined ? {} : { hostVersion }) }),
  );
}

export function parseGithubUrl(url: string): string {
  const text = url.trim();
  const slug = /^(?:https:\/\/(?:www\.)?github\.com\/|github:)?([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(text);
  const owner = slug?.[1];
  const name = slug?.[2];
  if (owner === undefined || name === undefined || owner === "." || owner === ".." || name === "." || name === "..") {
    throw refusal(AiErrorCode.InvalidInput, `"${url}" is not a GitHub repository: use https://github.com/owner/repo, github:owner/repo or owner/repo`, { url });
  }
  return `github:${owner}/${name}`;
}

export async function addCommunityUrl(host: CommunityHost, input: { readonly url: string; readonly version?: string; readonly sha256?: string; readonly trusted?: boolean }): Promise<ICommunityDone> {
  const repo = parseGithubUrl(input.url);
  const store = storeOf(host);
  requireAllowed(host);
  const installer = installerOf(store);
  let id: string;
  try {
    id = (await installer.inspect(repo, input.version)).id;
  } catch (error) {
    return spellRefusal(error);
  }
  requireFreeId(host, id);
  const listed = (await entriesOf(host, store)).find((one) => one.id === id);
  const held = recordOf(store, id);
  const other = listed !== undefined && listed.repo !== repo ? listed.repo : held?.source !== undefined && held.source !== repo ? held.source : undefined;
  if (other !== undefined) {
    throw refusal(AiErrorCode.InvalidInput, `a plugin named "${id}" already comes from ${other}`, { id, repo: other });
  }
  const current = stateOf(host, store, id);
  const started = begin(current, CommunityEvent.Install);
  if (started.state !== CommunityState.Downloading || started.flow !== CommunityFlow.Install) {
    return doneOf(id, current, `${id} is ${current.state}: nothing to install`, false);
  }
  const hostVersion = host.hostVersion ?? runtimeHostVersion();
  return await download(host, store, id, started, CommunityFlow.Install, () =>
    installer.install(repo, { expectedId: id, ...(input.version === undefined ? {} : { version: input.version }), ...(input.sha256 === undefined ? {} : { expectedSha256: input.sha256 }), ...(input.trusted === true ? { trusted: true } : {}), ...(hostVersion === undefined ? {} : { hostVersion }) }),
  );
}

export interface ICommunityUpdateChecked extends ICommunityDone {
  readonly latest: { readonly version: string; readonly sha256: string; readonly capabilities: readonly string[] } | null;
}

export async function checkCommunityUpdate(host: CommunityHost, input: { readonly id: string }): Promise<ICommunityUpdateChecked> {
  const store = storeOf(host);
  const current = stateOf(host, store, input.id);
  if (recordOf(store, input.id) === undefined) {
    throw refusal("marketplace_not_found", `${input.id} is not installed`, { id: input.id });
  }
  let checked: Awaited<ReturnType<IEngineInstaller["checkUpdate"]>>;
  try {
    checked = await installerOf(store).checkUpdate(input.id);
  } catch (error) {
    return spellRefusal(error);
  }
  const next = checked.updateAvailable ? keep(host, input.id, reduceCommunity(current, { event: CommunityEvent.UpdateFound })) : current;
  const latest = checked.updateAvailable ? { version: checked.inspected.version, sha256: checked.inspected.sha256, capabilities: checked.inspected.capabilities } : null;
  return { ...doneOf(input.id, next, checked.updateAvailable ? `${input.id} ${checked.inspected.version} is available` : `${input.id} is up to date`, next !== current), latest };
}

export async function updateCommunity(host: CommunityHost, input: { readonly id: string; readonly trusted?: boolean }): Promise<ICommunityDone> {
  const store = storeOf(host);
  requireAllowed(host);
  let current = stateOf(host, store, input.id);
  if (current.state === CommunityState.Enabled || current.state === CommunityState.InstalledDisabled) {
    await checkCommunityUpdate(host, { id: input.id });
    current = stateOf(host, store, input.id);
  }
  const started = begin(current, CommunityEvent.Update);
  if (started.state !== CommunityState.Downloading || started.flow !== CommunityFlow.Update) {
    return doneOf(input.id, current, `${input.id} has no update to install`, false);
  }
  const installer = installerOf(store);
  const previous = recordOf(store, input.id);
  const hostVersion = host.hostVersion ?? runtimeHostVersion();
  return await download(host, store, input.id, started, CommunityFlow.Update, () => installer.update(input.id, { ...(input.trusted === true ? { trusted: true } : {}), ...(hostVersion === undefined ? {} : { hostVersion }) }), previous);
}

export async function uninstallCommunity(host: CommunityHost, input: { readonly id: string }): Promise<ICommunityDone> {
  const store = storeOf(host);
  const current = stateOf(host, store, input.id);
  const removing = begin(current, CommunityEvent.Remove);
  if (removing.state !== CommunityState.Removing) {
    return doneOf(input.id, current, `${input.id} is ${current.state}: nothing to remove`, false);
  }
  keep(host, input.id, removing);
  try {
    if (host.kernel.snapshot().plugins.some((plugin) => plugin.id === input.id && plugin.trust === PluginTrust.Marketplace)) {
      await host.kernel.unmount(input.id);
    }
    installerOf(store).uninstall(input.id);
  } catch (error) {
    keep(host, input.id, reduceCommunity(removing, { event: CommunityEvent.Fail, reason: error instanceof Error ? error.message : String(error) }));
    return spellRefusal(error);
  }
  const gone = keep(host, input.id, run(removing, CommunityEvent.Removed));
  return doneOf(input.id, gone, `Removed ${input.id}`, true);
}

export async function setCommunityEnabled(host: CommunityHost, ref: string, enabled: boolean): Promise<IMarketplaceDone> {
  const store = storeOf(host);
  const id = idOfRef(ref);
  if (enabled) {
    requireAllowed(host);
  }
  const current = stateOf(host, store, id);
  const next = reduceCommunity(current, { event: enabled ? CommunityEvent.Enable : CommunityEvent.Disable });
  const done = (message: string, changed: boolean): IMarketplaceDone => ({ kind: MarketplaceKind.Plugin, ref, name: ref, message, changed });
  if (next === current) {
    return done(`${ref} is ${current.state}: nothing to change`, false);
  }
  try {
    store.setEnabled(ref, enabled, Scope.User);
  } catch (error) {
    return spellRefusal(error);
  }
  keep(host, id, next);
  await syncCommunity(host);
  return done(`${enabled ? "Enabled" : "Disabled"} ${ref}.`, true);
}

type Called = { readonly caller: { readonly id: string } };

export const pluginsCatalogueList = async (host: CommunityHost, input: { readonly query?: string }): Promise<ICommunityCatalogue> => await listCommunity(host, input);
export const communityGateGet = (host: CommunityHost): ICommunityGateSet => getCommunityGate(host);
export const communityGateSet = async (host: CommunityHost, input: Called & { readonly gate: CommunityGate }): Promise<ICommunityGateSet> => await setCommunityGate(host, input.gate, input.caller.id);
