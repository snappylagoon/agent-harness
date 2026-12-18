/**
 * The host's plugin audit trail (docs/PLUGIN_CAPABILITIES.md, "Audit"). It is append-only: the one write is `record`, which publishes a
 * `plugin.audit` event; there is no update and no delete. Only the host owns it. The plugin ctx has no handle to it, so a plugin never
 * writes its own trail. A fact is published only after the change it describes was committed (a rolled-back unit records nothing).
 */

import { AsyncLock } from "@agent-harness/core";
import { PluginAuditKind } from "@agent-harness/event-bus";
import type { PluginAuditPayload } from "@agent-harness/event-bus";
import { PluginCapability } from "@agent-harness/kernel";

export { PluginAuditKind };

/** The capabilities whose use is worth a trail on its own, when a plugin uses them (`audit.sensitiveUse`). */
export const SENSITIVE_CAPABILITIES: ReadonlySet<string> = new Set<string>([PluginCapability.Secrets, PluginCapability.Native, PluginCapability.Network]);

export const SYSTEM_ACTOR = "system";

export interface IAuditEntry {
  readonly plugin: string;
  readonly capability: string;
  readonly tier: string;
  readonly codeHash: string;
  readonly actor: string;
  readonly kind: PluginAuditKind;
  readonly beforeHash?: string;
  readonly afterHash?: string;
}

export interface IAuditDeps {
  /** Publish one `plugin.audit` event on the host's bus (best effort: the operation that was audited already happened). */
  readonly publish: (data: PluginAuditPayload) => Promise<void>;
  readonly now: () => number;
  /** The mounted plugins, to fill the tier and the code hash of a fact the caller only names by id. */
  readonly plugins: () => readonly { readonly id: string; readonly trust: string; readonly bundle?: string }[];
}

export class PluginAudit {
  private readonly queue = new AsyncLock();

  constructor(private readonly deps: IAuditDeps) {}

  /** Append one fact. Facts are published in the order they were recorded. */
  record(entry: IAuditEntry): void {
    const payload: PluginAuditPayload = {
      kind: entry.kind,
      plugin: entry.plugin,
      capability: entry.capability,
      tier: entry.tier,
      code_hash: entry.codeHash,
      actor: entry.actor,
      at: this.deps.now(),
      ...(entry.beforeHash === undefined ? {} : { before_hash: entry.beforeHash }),
      ...(entry.afterHash === undefined ? {} : { after_hash: entry.afterHash }),
    };
    void this.queue.run(async () => {
      try {
        await this.deps.publish(payload);
      } catch {
        // an audit fact is best effort on the bus; the host log is not the place for a plugin's arguments either
      }
    });
  }

  /** A fact about a plugin named by id: the tier and the code hash come from what is mounted now. */
  recordFor(kind: PluginAuditKind, plugin: string, capability: string, actor: string, hashes: { readonly beforeHash?: string; readonly afterHash?: string } = {}): void {
    const mounted = this.deps.plugins().find((row) => row.id === plugin);
    this.record({ kind, plugin, capability, tier: mounted?.trust ?? "", codeHash: mounted?.bundle ?? "", actor, ...hashes });
  }

  /** The kernel's `onCapabilityDenied`: a plugin used a capability it does not hold. */
  denied = (plugin: string, capability: string): void => {
    this.recordFor(PluginAuditKind.CapabilityDenied, plugin, capability, plugin);
  };

  /** A plugin uses a capability that deserves its own line (`secrets`, `native`, `network`); any other capability is not recorded. */
  sensitiveUse = (plugin: string, capability: string): void => {
    if (SENSITIVE_CAPABILITIES.has(capability.split(":")[0] ?? capability)) {
      this.recordFor(PluginAuditKind.SensitiveUse, plugin, capability, plugin);
    }
  };

  /** Wait for the facts recorded so far to be published. */
  async flush(): Promise<void> {
    await this.queue.run(async () => undefined);
  }
}
