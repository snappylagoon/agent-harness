
import { AsyncLock } from "@agent-harness/core";
import { PluginAuditKind } from "@agent-harness/event-bus";
import type { PluginAuditPayload } from "@agent-harness/event-bus";
import { PluginCapability } from "@agent-harness/kernel";
import { runDetached } from "@agent-harness/storage";

export { PluginAuditKind };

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
  readonly publish: (data: PluginAuditPayload) => Promise<void>;
  readonly now: () => number;
  readonly plugins: () => readonly { readonly id: string; readonly trust: string; readonly bundle?: string }[];
}

export class PluginAudit {
  private readonly queue = new AsyncLock();

  constructor(private readonly deps: IAuditDeps) {}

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
    // A grant write records its audit inside its unit; the publish opens its own unit and must wait for that one to end, so it starts without the lease context.
    void runDetached(() => this.queue.run(async () => {
      try {
        await this.deps.publish(payload);
      } catch {
      }
    }));
  }

  recordFor(kind: PluginAuditKind, plugin: string, capability: string, actor: string, hashes: { readonly beforeHash?: string; readonly afterHash?: string } = {}): void {
    const mounted = this.deps.plugins().find((row) => row.id === plugin);
    this.record({ kind, plugin, capability, tier: mounted?.trust ?? "", codeHash: mounted?.bundle ?? "", actor, ...hashes });
  }

  denied = (plugin: string, capability: string): void => {
    this.recordFor(PluginAuditKind.CapabilityDenied, plugin, capability, plugin);
  };

  sensitiveUse = (plugin: string, capability: string): void => {
    if (SENSITIVE_CAPABILITIES.has(capability.split(":")[0] ?? capability)) {
      this.recordFor(PluginAuditKind.SensitiveUse, plugin, capability, plugin);
    }
  };

  async flush(): Promise<void> {
    await this.queue.run(async () => undefined);
  }
}
