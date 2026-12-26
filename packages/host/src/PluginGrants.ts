
import { AiErrorCode, AsyncLock, newId } from "@agent-harness/core";
import { runDetached } from "@agent-harness/storage";
import { createHash } from "node:crypto";
import {
  ENFORCED_CAPABILITIES,
  PluginCapability,
  GrantEventKind,
  GrantExpiry,
  GrantStatus,
  PluginTrust,
  TierRule,
  defaultExpiry,
  formatCapability,
  legacyCapability,
  grantStep,
  isRefusedNow,
  parseCapability,
  tierRule,
} from "@agent-harness/kernel";
import type { GrantEvent, GrantState, IGrantSource, PluginCapabilityName } from "@agent-harness/kernel";
import { SessionRefused } from "@agent-harness/sessions/services";
import { PluginAuditKind, SYSTEM_ACTOR } from "./PluginAudit";
import type { PluginAudit } from "./PluginAudit";
import type { PluginGrantRecord, PluginGrantRow } from "@agent-harness/storage";

export const PluginCapabilityState = { ...GrantStatus, Refused: "refused" } as const;
export type PluginCapabilityState = (typeof PluginCapabilityState)[keyof typeof PluginCapabilityState];

export interface IPluginCapabilityRow {
  readonly capability: string;
  readonly state: PluginCapabilityState;
  readonly enforced: boolean;
  readonly needsSecond: boolean;
}

export interface IGrantStore {
  listGrants(plugin: string): Promise<readonly PluginGrantRow[]>;
  applyGrant(input: {
    readonly plugin: string;
    readonly bundleHash: string;
    readonly capability: string;
    readonly next: PluginGrantRecord;
    readonly expectRequestId?: string | null;
  }): Promise<{ readonly applied: boolean }>;
  purgeOldHashes(plugin: string, keepHash: string): Promise<number>;
}

export interface IGrantsDeps {
  readonly withStore: <T>(work: (store: IGrantStore) => Promise<T>) => Promise<T | undefined>;
  readonly plugins: () => readonly { readonly id: string; readonly capabilities: readonly string[]; readonly trust: PluginTrust; readonly bundle?: string }[];
  readonly now: () => number;
  readonly allow?: Readonly<Record<string, readonly string[]>>;
  readonly audit?: PluginAudit;
}

export interface IApproveInput {
  readonly grantedBy: string;
  readonly confirmationId?: string;
  readonly expiry?: GrantExpiry;
}

export interface IGrantOutcome {
  readonly changed: boolean;
  readonly state: GrantState | null;
  readonly needsSecond: boolean;
}

const DAY_MS = 86_400_000;
const EXPIRY_MS: Record<GrantExpiry, number | null> = {
  [GrantExpiry.None]: null,
  [GrantExpiry.Once]: 3_600_000,
  [GrantExpiry.Session]: 12 * 3_600_000,
  [GrantExpiry.Days30]: 30 * DAY_MS,
};

const hashOf = (state: GrantState | null): string => createHash("sha256").update(state?.status ?? "none").digest("hex").slice(0, 16);

export function confirmStep(needsSecond: boolean, first: string | null, confirmationId: string): { readonly done: boolean; readonly first: string | null } {
  if (!needsSecond) {
    return { done: true, first };
  }
  if (first === null) {
    return { done: false, first: confirmationId };
  }
  return first === confirmationId ? { done: false, first } : { done: true, first: null };
}

const requestIdOf = (state: GrantState | null): string | null => (state?.status === GrantStatus.Requested || state?.status === GrantStatus.Granted ? state.requestId : null);

function recordOf(state: GrantState): PluginGrantRecord {
  switch (state.status) {
    case GrantStatus.Requested:
      return { state: state.status, requestId: state.requestId };
    case GrantStatus.Granted:
      return {
        state: state.status,
        requestId: state.requestId,
        grantedBy: state.grantedBy,
        grantedAt: new Date(state.grantedAt),
        ...(state.expiresAt === null ? {} : { expiresAt: new Date(state.expiresAt) }),
      };
    default:
      return { state: state.status, at: new Date(state.at) };
  }
}

function stateOf(row: PluginGrantRow): GrantState | null {
  switch (row.state) {
    case GrantStatus.Requested:
      return { status: GrantStatus.Requested, requestId: row.requestId ?? "", bundleHash: row.bundleHash };
    case GrantStatus.Granted:
      return {
        status: GrantStatus.Granted,
        grantedBy: row.grantedBy ?? "",
        grantedAt: row.grantedAt?.getTime() ?? 0,
        expiresAt: row.expiresAt?.getTime() ?? null,
        bundleHash: row.bundleHash,
        requestId: row.requestId ?? "",
      };
    case GrantStatus.Denied:
    case GrantStatus.Revoked:
    case GrantStatus.Expired:
      return { status: row.state, at: row.grantedAt?.getTime() ?? 0, bundleHash: row.bundleHash };
    default:
      return null;
  }
}

// Keep persisted grant keys stable across the vocabulary change.
const grantWireOf = (wire: string): string => {
  const parsed = parseCapability(wire);
  return parsed.ok ? formatCapability({ ...parsed, name: legacyCapability(parsed.name) }) : wire;
};
const keyOf = (plugin: string, hash: string, wire: string): string => `${plugin}\0${hash}\0${grantWireOf(wire)}`;

export class PluginGrants implements IGrantSource {
  private readonly cache = new Map<string, GrantState>();
  private readonly firsts = new Map<string, string>();
  private readonly writes = new AsyncLock();
  readonly failures: string[] = [];

  constructor(private readonly deps: IGrantsDeps) {}


  get(pluginId: string, bundleHash: string, capability: string): GrantState | null {
    const key = keyOf(pluginId, bundleHash, capability);
    let record = this.cache.get(key) ?? null;
    if (record === null) {
      record = this.step(pluginId, bundleHash, capability, this.declaredEvent(pluginId, bundleHash, capability))?.state ?? null;
    }
    if (record?.status === GrantStatus.Granted && record.expiresAt !== null && record.expiresAt <= this.deps.now()) {
      record = this.step(pluginId, bundleHash, capability, { kind: GrantEventKind.Expired, now: this.deps.now() })?.state ?? null;
    }
    return record;
  }

  private trustOfPlugin(pluginId: string): PluginTrust | undefined {
    return this.deps.plugins().find((plugin) => plugin.id === pluginId)?.trust;
  }

  codeChanged(pluginId: string, newHash: string): void {
    const trust = this.trustOfPlugin(pluginId) ?? PluginTrust.User;
    const prefix = `${pluginId}\0`;
    for (const [key, record] of [...this.cache]) {
      const [, hash, wire] = key.split("\0") as [string, string, string];
      if (!key.startsWith(prefix) || hash === newHash || this.cache.has(keyOf(pluginId, newHash, wire))) {
        continue;
      }
      this.step(pluginId, newHash, wire, { kind: GrantEventKind.CodeChanged, bundleHash: newHash, requestId: newId(), trust }, record);
    }
    this.enqueue(async (store) => void (await store.purgeOldHashes(pluginId, newHash)));
  }


  async hydrate(): Promise<readonly string[]> {
    const holding: string[] = [];
    for (const plugin of this.deps.plugins()) {
      const rows = (await this.deps.withStore((store) => store.listGrants(plugin.id))) ?? [];
      for (const row of rows) {
        const state = stateOf(row);
        if (state !== null) {
          if (state.status === GrantStatus.Granted && row.bundleHash === (plugin.bundle ?? "") && plugin.trust !== PluginTrust.Bundled) {
            holding.push(plugin.id);
          }
          this.cache.set(keyOf(plugin.id, row.bundleHash, row.capability), state);
        }
      }
      this.reconcile(plugin.id);
    }
    await this.flush();
    return [...new Set(holding)];
  }

  reconcile(pluginId: string): void {
    const plugin = this.deps.plugins().find((candidate) => candidate.id === pluginId);
    if (plugin === undefined) {
      return;
    }
    const hash = plugin.bundle ?? "";
    for (const wire of plugin.capabilities) {
      this.get(pluginId, hash, wire);
    }
    for (const key of [...this.cache.keys()]) {
      const [id, recordHash, wire] = key.split("\0") as [string, string, string];
      if (id === pluginId && recordHash === hash && !plugin.capabilities.some((declared) => grantWireOf(declared) === grantWireOf(wire))) {
        this.step(pluginId, hash, wire, { kind: GrantEventKind.DeclarationDropped, now: this.deps.now() });
      }
    }
  }

  async request(pluginId: string, wire: string): Promise<IGrantOutcome> {
    const { hash } = this.contextOf(pluginId, wire);
    const event = this.declaredEvent(pluginId, hash, wire);
    return await this.settle(pluginId, hash, wire, event ?? undefined);
  }

  async approve(pluginId: string, wire: string, input: IApproveInput): Promise<IGrantOutcome> {
    const { hash, trust, name } = this.contextOf(pluginId, wire);
    const rule = tierRule(name, trust);
    if (isRefusedNow(rule)) {
      throw new SessionRefused(AiErrorCode.CapabilityDenied, `${wire} cannot be granted to a ${trust} plugin`);
    }
    const record = this.get(pluginId, hash, wire);
    if (record?.status !== GrantStatus.Requested) {
      return { changed: false, state: record, needsSecond: false };
    }
    const key = keyOf(pluginId, hash, wire);
    const second = rule === TierRule.SecondConfirmation || rule === TierRule.OperatorAllowSecond;
    if (second && input.confirmationId === undefined) {
      throw new SessionRefused(AiErrorCode.InvalidInput, `${wire} needs two separate approvals: give a confirmation_id`);
    }
    const taken = confirmStep(second, this.firsts.get(key) ?? null, input.confirmationId ?? "");
    if (!taken.done) {
      this.firsts.set(key, taken.first ?? "");
      return { changed: false, state: record, needsSecond: true };
    }
    this.firsts.delete(key);
    const now = this.deps.now();
    const expiry = input.expiry ?? defaultExpiry(name, trust);
    const span = EXPIRY_MS[expiry];
    return await this.settle(
      pluginId,
      hash,
      wire,
      { kind: GrantEventKind.Approved, requestId: record.requestId, bundleHash: hash, grantedBy: input.grantedBy, now, expiresAt: span === null ? null : now + span },
      input.grantedBy,
    );
  }

  async deny(pluginId: string, wire: string, actor: string = SYSTEM_ACTOR): Promise<IGrantOutcome> {
    const { hash } = this.contextOf(pluginId, wire);
    const record = this.get(pluginId, hash, wire);
    if (record?.status !== GrantStatus.Requested) {
      return { changed: false, state: record, needsSecond: false };
    }
    this.firsts.delete(keyOf(pluginId, hash, wire));
    return await this.settle(pluginId, hash, wire, { kind: GrantEventKind.Denied, requestId: record.requestId, bundleHash: hash, now: this.deps.now() }, actor);
  }

  async revoke(pluginId: string, wire: string, actor: string = SYSTEM_ACTOR): Promise<IGrantOutcome> {
    const { hash } = this.contextOf(pluginId, wire);
    return await this.settle(pluginId, hash, wire, { kind: GrantEventKind.Revoked, now: this.deps.now() }, actor);
  }

  async expire(pluginId: string, wire: string): Promise<IGrantOutcome> {
    const { hash } = this.contextOf(pluginId, wire);
    return await this.settle(pluginId, hash, wire, { kind: GrantEventKind.Expired, now: this.deps.now() });
  }

  rowsOf(pluginId: string): readonly IPluginCapabilityRow[] {
    const plugin = this.deps.plugins().find((candidate) => candidate.id === pluginId);
    if (plugin === undefined) {
      return [];
    }
    const hash = plugin.bundle ?? "";
    return plugin.capabilities.flatMap((wire) => {
      const parsed = parseCapability(wire);
      if (!parsed.ok) {
        return [];
      }
      const record = this.cache.get(keyOf(pluginId, hash, wire)) ?? null;
      const state = this.stateIn(plugin.trust, parsed.name, wire, pluginId, record);
      return [{ capability: wire, state, enforced: ENFORCED_CAPABILITIES.has(parsed.name), needsSecond: this.firsts.has(keyOf(pluginId, hash, wire)) }];
    });
  }

  grantedTopics(pluginId: string): readonly string[] {
    const plugin = this.deps.plugins().find((candidate) => candidate.id === pluginId);
    if (plugin === undefined) {
      return [];
    }
    const hash = plugin.bundle ?? "";
    return plugin.capabilities.flatMap((wire) => {
      const parsed = parseCapability(wire);
      if (!parsed.ok || parsed.name !== PluginCapability.EventsSubscribe || parsed.scope === undefined) {
        return [];
      }
      const state = this.stateIn(plugin.trust, parsed.name, wire, pluginId, this.get(pluginId, hash, wire));
      return state === PluginCapabilityState.Granted ? [parsed.scope[0] as string] : [];
    });
  }

  async flush(): Promise<void> {
    await this.writes.run(async () => undefined);
  }


  private stateIn(trust: PluginTrust, name: PluginCapabilityName, wire: string, pluginId: string, record: GrantState | null): PluginCapabilityState {
    if (isRefusedNow(tierRule(name, trust))) {
      return PluginCapabilityState.Refused;
    }
    if (trust === PluginTrust.Bundled || this.deps.allow?.[pluginId]?.some((allowed) => grantWireOf(allowed) === grantWireOf(wire)) === true) {
      return PluginCapabilityState.Granted;
    }
    return record?.status ?? PluginCapabilityState.Requested;
  }

  private contextOf(pluginId: string, wire: string): { readonly hash: string; readonly trust: PluginTrust; readonly name: PluginCapabilityName } {
    const plugin = this.deps.plugins().find((candidate) => candidate.id === pluginId);
    const parsed = parseCapability(wire);
    if (plugin === undefined || !plugin.capabilities.some((declared) => grantWireOf(declared) === grantWireOf(wire)) || !parsed.ok) {
      throw new SessionRefused(AiErrorCode.InvalidInput, `plugin "${pluginId}" does not declare "${wire}"`);
    }
    return { hash: plugin.bundle ?? "", trust: plugin.trust, name: parsed.name };
  }

  private declaredEvent(pluginId: string, hash: string, wire: string): GrantEvent | null {
    const parsed = parseCapability(wire);
    const trust = this.trustOfPlugin(pluginId) ?? PluginTrust.User;
    if (!parsed.ok || isRefusedNow(tierRule(parsed.name, trust))) {
      return null;
    }
    return { kind: GrantEventKind.Declared, trust, requestId: newId(), bundleHash: hash, now: this.deps.now() };
  }

  private async settle(pluginId: string, hash: string, wire: string, event?: GrantEvent, actor?: string): Promise<IGrantOutcome> {
    const before = this.cache.get(keyOf(pluginId, hash, wire)) ?? null;
    const after = event === undefined ? before : (this.step(pluginId, hash, wire, event, undefined, actor)?.state ?? before);
    await this.flush();
    return { changed: after !== before, state: after, needsSecond: false };
  }

  private step(pluginId: string, hash: string, wire: string, event: GrantEvent | null, from?: GrantState, actor?: string): { readonly state: GrantState | null } | null {
    if (event === null) {
      return null;
    }
    wire = grantWireOf(wire);
    const key = keyOf(pluginId, hash, wire);
    const before = from ?? this.cache.get(key) ?? null;
    const after = grantStep(before, event);
    if (after === before || after === null) {
      return { state: before };
    }
    this.cache.set(key, after);
    const expect = from === undefined ? requestIdOf(before) : null;
    this.enqueue(async (store) => {
      const written = await store.applyGrant({ plugin: pluginId, bundleHash: hash, capability: wire, next: recordOf(after), expectRequestId: expect });
      if (written.applied) {
        this.deps.audit?.recordFor(PluginAuditKind.GrantTransition, pluginId, wire, actor ?? (after.status === GrantStatus.Granted ? after.grantedBy : SYSTEM_ACTOR), {
          beforeHash: hashOf(before),
          afterHash: hashOf(after),
        });
      }
    });
    return { state: after };
  }

  private enqueue(write: (store: IGrantStore) => Promise<void>): void {
    // Started from a hook that may run inside a unit: the write opens its own unit later, without the lease context of the starter.
    void runDetached(() => this.writes.run(async () => {
      try {
        await this.deps.withStore(write);
      } catch (error) {
        this.failures.push(error instanceof Error ? error.message : String(error));
      }
    }));
  }
}
