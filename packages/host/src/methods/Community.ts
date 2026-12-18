/**
 * Community plugins on the host (docs/PLUGINS.md, "Community plugins"): the catalogue, the install state machine, the gate and the mount of the
 * enabled ones. The engine installer (`plugin-marketplace`, `EngineInstaller`) fetches and records; the reducer (`reduceCommunity`) owns every state
 * change; this file connects them to the kernel. A community plugin mounts as a row with `source: "marketplace"`, so the kernel gives it trust
 * `marketplace` and kind `community`. The row is never written to the plugins file or the overrides file: the install state owns `enabled`.
 *
 * | Trigger                                  | Reducer events                      | Effect on the kernel                         |
 * |------------------------------------------|-------------------------------------|----------------------------------------------|
 * | install, trusted false                   | install, downloaded, declined       | none: the answer says what to approve        |
 * | install, trusted true                    | install, downloaded, approved       | none: a new install is off                   |
 * | update_check finds a new release         | update_found                        | none                                         |
 * | update, trusted true                     | update, downloaded, approved        | remount when it is on                        |
 * | enable, disable                          | enable, disable                     | mount, unmount                               |
 * | uninstall                                | remove, removed                     | unmount                                      |
 * | gate set, boot                           | (none)                              | mount the enabled ones, or unmount them all  |
 *
 * Safe mode and the global kill always win: nothing mounts while either is on, whatever the gate says.
 */

import { AiErrorCode } from "@agent-harness/core";
import type { IKernel, IPluginRowInput } from "@agent-harness/kernel";
import { PluginTrust, RowSource } from "@agent-harness/kernel";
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

/** How long a read catalogue is kept before it is read again. */
const CATALOGUE_TTL_MS = 5 * 60 * 1000;

const COMMUNITY_SUFFIX = `@${COMMUNITY_MARKETPLACE}`;

/** What the host keeps for community plugins that is not in the install state: the gate, the states that are only in flight, the catalogue read last. */
export class CommunityRuntime {
  readonly gate: CommunityGateStore;
  /** In-flight and derived states: downloading, removing, failed and update_available. Installed and available are read from the install state. */
  readonly states = new Map<string, CommunityStateValue>();
  private cached: { readonly source: string; readonly at: number; readonly entries: readonly ICommunityEntry[] } | undefined;

  constructor(
    overridesPath: string | undefined,
    /** The community catalogue: a folder, `owner/repo` or a git URL (`community-plugins.json` at its root). Left out, the catalogue is empty. */
    readonly catalogueSource?: string,
  ) {
    this.gate = new CommunityGateStore(communityGatePath(overridesPath));
  }

  readCatalogue(read: (source: string) => readonly ICommunityEntry[], refresh: boolean): readonly ICommunityEntry[] {
    if (this.catalogueSource === undefined) {
      return [];
    }
    if (!refresh && this.cached !== undefined && this.cached.source === this.catalogueSource && Date.now() - this.cached.at < CATALOGUE_TTL_MS) {
      return this.cached.entries;
    }
    const entries = read(this.catalogueSource);
    this.cached = { source: this.catalogueSource, at: Date.now(), entries };
    return entries;
  }
}

export type CommunityHost = {
  readonly kernel: IKernel;
  readonly community: CommunityRuntime;
  readonly pluginAudit: PluginAudit;
};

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

// ── rows ────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** The plugin row of an installed community plugin. The source `marketplace` makes the kernel give it trust `marketplace`; the plugin names none. */
const rowOf = (one: IInstalled): IPluginRowInput => ({ id: idOfRef(one.spec), module: one.entry ?? "", source: RowSource.Marketplace, options: {}, enabled: true });

/** Whether community plugins may mount at all: the gate allows it, and neither safe mode nor the global kill is on. */
const mayMount = (host: CommunityHost): boolean => host.community.gate.get() === CommunityGate.Allowed && !host.kernel.safeMode() && !host.kernel.globalKill();

/**
 * The rows to mount at boot: the enabled engine installs found in the install state of the `marketplace` row, when the gate is `allowed` and safe mode is off.
 * It reads the files only: the kernel is not up yet.
 */
export function marketplaceRows(shipped: readonly IPluginRowInput[], gate: CommunityGateStore, safeMode: boolean): readonly IPluginRowInput[] {
  if (safeMode || gate.get() !== CommunityGate.Allowed) {
    return [];
  }
  const taken = new Set(shipped.map((row) => row.id));
  const stateDir = shipped.find((row) => row.module.endsWith("plugin-marketplace/Marketplace") || row.module.endsWith("plugin-marketplace/src/Marketplace"))?.options?.["stateDir"];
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

/**
 * Make the mounted community plugins match the install state and the gate: mount the enabled ones, unmount the others. `remount` names plugins whose files
 * changed (an update). A mounted plugin that is not a community one (another trust) is never touched.
 */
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

// ── the gate ────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface ICommunityGateSet {
  readonly gate: CommunityGate;
}

export const getCommunityGate = (host: Pick<CommunityHost, "community">): ICommunityGateSet => ({ gate: host.community.gate.get() });

/** Set the gate, write an audit fact, and mount or unmount the community plugins now. */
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

// ── the state of one plugin ─────────────────────────────────────────────────────────────────────────────────────────

const recordOf = (store: MarketplaceStore, id: string): IInstalled | undefined => store.listEngine().find((one) => one.spec === communitySpec(id));

/** The state now: the install state says installed, on or off; the runtime adds what is in flight. */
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

/** Keep a state the install state cannot show; drop the rest. */
function keep(host: CommunityHost, id: string, value: CommunityStateValue): CommunityStateValue {
  if (value.state === CommunityState.Available || value.state === CommunityState.Enabled || value.state === CommunityState.InstalledDisabled) {
    host.community.states.delete(id);
  } else {
    host.community.states.set(id, value);
  }
  return value;
}

type Plain = Exclude<CommunityEvent, typeof CommunityEvent.Fail>;

/** Apply events one after the other. */
const run = (value: CommunityStateValue, ...events: readonly Plain[]): CommunityStateValue => events.reduce<CommunityStateValue>((now, event) => reduceCommunity(now, { event }), value);

export interface INeedsTrust {
  readonly version: string;
  readonly repo: string;
  readonly sha256: string;
  readonly capabilities: readonly string[];
  readonly hashChanged: boolean;
  readonly capabilitiesChanged: boolean;
}

/** What every action answers: the new state, the buttons it allows, whether anything changed, and (when the person must approve) what they approve. */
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

// ── the catalogue ───────────────────────────────────────────────────────────────────────────────────────────────────

export interface ICommunityListed {
  readonly id: string;
  readonly title: string;
  readonly author: string;
  readonly description: string;
  readonly repo: string;
  readonly category: string;
  readonly installed: boolean;
  readonly updateAvailable: boolean;
  /** The installed version, or null. */
  readonly version: string | null;
  readonly enabled: boolean;
  readonly state: CommunityState;
  readonly actions: readonly string[];
}

export interface ICommunityCatalogue {
  readonly gate: CommunityGate;
  readonly items: readonly ICommunityListed[];
}

const entriesOf = (host: CommunityHost, store: MarketplaceStore, refresh = false): readonly ICommunityEntry[] => {
  try {
    return host.community.readCatalogue((source) => installerOf(store).catalogue(source), refresh);
  } catch (error) {
    return spellRefusal(error);
  }
};

function entryOf(host: CommunityHost, store: MarketplaceStore, id: string): ICommunityEntry {
  const entry = entriesOf(host, store).find((one) => one.id === id);
  if (entry === undefined) {
    throw refusal("marketplace_not_found", `"${id}" is not in the community catalogue`, { id });
  }
  return entry;
}

/** `plugins.catalogue.list`: the catalogue, with what is installed, whether an update is known, the state and its buttons. Read only: it works while the gate is restricted. */
export function listCommunity(host: CommunityHost, input: { readonly query?: string } = {}): ICommunityCatalogue {
  const store = storeOf(host);
  const needle = (input.query ?? "").trim().toLowerCase();
  const items = entriesOf(host, store)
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

/** `marketplace.community.inspect`: what the release brings, without bringing it in. */
export async function inspectCommunity(host: CommunityHost, input: { readonly id: string; readonly version?: string }): Promise<ICommunityInspected> {
  const store = storeOf(host);
  const entry = entryOf(host, store, input.id);
  try {
    const inspected = await installerOf(store).inspect(entry.repo, input.version, input.id);
    return { ...inspected, state: stateOf(host, store, input.id).state };
  } catch (error) {
    return spellRefusal(error);
  }
}

/** The id of a plugin that a bundled or own plugin already uses: a community plugin may not take it. */
function requireFreeId(host: CommunityHost, id: string): void {
  const taken = host.kernel.snapshot().plugins.find((plugin) => plugin.id === id);
  if (taken !== undefined && taken.trust !== PluginTrust.Marketplace) {
    throw refusal(AiErrorCode.InvalidInput, `a plugin named "${id}" already exists`, { id });
  }
}

/** Settle the answer of the installer into the state machine. */
async function settle(host: CommunityHost, store: MarketplaceStore, id: string, started: CommunityStateValue, flow: CommunityFlow, outcome: EngineOutcome): Promise<ICommunityDone> {
  if (outcome.status === EngineStatus.NeedsApproval) {
    const back = keep(host, id, run(started, CommunityEvent.Downloaded, CommunityEvent.Declined));
    return doneOf(id, back, `${id} ${outcome.inspected.version} needs your approval`, false, needsTrustOf(outcome.inspected, outcome.change));
  }
  if (outcome.status === EngineStatus.UpToDate) {
    host.community.states.delete(id);
    return doneOf(id, stateOf(host, store, id), `${id} is up to date`, false);
  }
  const now = keep(host, id, run(started, CommunityEvent.Downloaded, CommunityEvent.Approved));
  if (flow === CommunityFlow.Update) {
    await syncCommunity(host, [id]);
  }
  return doneOf(id, now, `${flow === CommunityFlow.Update ? "Updated" : "Installed"} ${id} ${outcome.inspected.version}`, true);
}

/** Run one download step: the reducer starts it, the installer does it, a failure is a `failed` state. */
async function download(host: CommunityHost, store: MarketplaceStore, id: string, started: CommunityStateValue, flow: CommunityFlow, work: () => Promise<EngineOutcome>): Promise<ICommunityDone> {
  keep(host, id, started);
  let outcome: EngineOutcome;
  try {
    outcome = await work();
  } catch (error) {
    keep(host, id, reduceCommunity(started, { event: CommunityEvent.Fail, reason: error instanceof Error ? error.message : String(error) }));
    return spellRefusal(error);
  }
  return await settle(host, store, id, started, flow, outcome);
}

/** Start a step: a failed plugin goes back to the step that failed (`retry`); any other state takes `event`. A state that cannot take it comes back unchanged. */
const begin = (held: CommunityStateValue, event: Plain): CommunityStateValue => (held.state === CommunityState.Failed ? reduceCommunity(held, { event: CommunityEvent.Retry }) : reduceCommunity(held, { event }));

/** `marketplace.community.install`: without `trusted` the answer says what to approve and nothing is downloaded to keep; with it the plugin is installed, off. */
export async function installCommunity(host: CommunityHost, input: { readonly id: string; readonly version?: string; readonly sha256?: string; readonly trusted?: boolean }): Promise<ICommunityDone> {
  const store = storeOf(host);
  requireAllowed(host);
  const entry = entryOf(host, store, input.id);
  requireFreeId(host, input.id);
  const current = stateOf(host, store, input.id);
  const started = begin(current, CommunityEvent.Install);
  if (started.state !== CommunityState.Downloading || started.flow !== CommunityFlow.Install) {
    return doneOf(input.id, current, `${input.id} is ${current.state}: nothing to install`, false);
  }
  const installer = installerOf(store);
  return await download(host, store, input.id, started, CommunityFlow.Install, () =>
    installer.install(entry.repo, { expectedId: input.id, ...(input.version === undefined ? {} : { version: input.version }), ...(input.sha256 === undefined ? {} : { expectedSha256: input.sha256 }), ...(input.trusted === true ? { trusted: true } : {}) }),
  );
}

/** `https://github.com/owner/repo` (with an optional `.git`, slash or `www.`), `github:owner/repo` or `owner/repo` to `github:owner/repo`. Anything else is `invalid_input`. */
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

/**
 * `marketplace.community.add_url`: install from a GitHub repository that the catalogue does not list. The id comes from the release `plugin.json`
 * (inspect first, then the same install flow and reducer as `install`). The install record keeps the repo as its source. The plugin still gets trust
 * `marketplace`; there is no catalogue review.
 */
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
  const listed = entriesOf(host, store).find((one) => one.id === id);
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
  return await download(host, store, id, started, CommunityFlow.Install, () =>
    installer.install(repo, { expectedId: id, ...(input.version === undefined ? {} : { version: input.version }), ...(input.sha256 === undefined ? {} : { expectedSha256: input.sha256 }), ...(input.trusted === true ? { trusted: true } : {}) }),
  );
}

export interface ICommunityUpdateChecked extends ICommunityDone {
  /** The newest release, when an update is known. */
  readonly latest: { readonly version: string; readonly sha256: string; readonly capabilities: readonly string[] } | null;
}

/** `marketplace.community.update_check`: look at the newest release. A new version, entry file or capability set makes the state `update_available`. */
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

/** `marketplace.community.update`: move to the newest release. Without `trusted` the answer says what changed; a new entry file or capability set needs a new approval. */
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
  return await download(host, store, input.id, started, CommunityFlow.Update, () => installer.update(input.id, input.trusted === true ? { trusted: true } : {}));
}

/** `marketplace.community.uninstall`: unmount, then delete the files and the install record. Allowed while the gate is restricted. */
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

/** Turn an installed community plugin on or off: the install state keeps the choice, the kernel mounts or unmounts it now. Enabling needs the gate `allowed`. */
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

export const pluginsCatalogueList = (host: CommunityHost, input: { readonly query?: string }): ICommunityCatalogue => listCommunity(host, input);
export const communityGateGet = (host: CommunityHost): ICommunityGateSet => getCommunityGate(host);
export const communityGateSet = async (host: CommunityHost, input: Called & { readonly gate: CommunityGate }): Promise<ICommunityGateSet> => await setCommunityGate(host, input.gate, input.caller.id);
