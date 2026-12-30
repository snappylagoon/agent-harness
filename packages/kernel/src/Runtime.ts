import { createRuntime, type Runtime, type RuntimeLease } from "@snappylagoon/core";
import { Context, type Plugin } from "@deepseek-ai/cordis";

// One kernel owns these service names on a root. Other host effects are borrowed.
const roots = new WeakSet<Context>();
const prefix = "@agent-harness/kernel/";

type RuntimeOwner =
  | { kind: "shared"; runtime: Runtime; ownership: "owned" | "borrowed"; leases: RuntimeLease[] }
  | { kind: "legacy"; context: Context };

export class KernelRuntime {
  private readonly owner: RuntimeOwner;
  private disposal: Promise<void> | undefined;

  constructor(runtime?: Runtime | "legacy") {
    this.owner = runtime === "legacy"
      ? { kind: "legacy", context: new Context() }
      : { kind: "shared", runtime: runtime ?? createRuntime(), ownership: runtime === undefined ? "owned" : "borrowed", leases: [] };
    if (roots.has(this.context)) throw new Error("Cordis root already has a Harness kernel");
    roots.add(this.context);
  }

  get context(): Context {
    return this.owner.kind === "shared" ? this.owner.runtime.context : this.owner.context;
  }

  async mount(id: string, plugin: Plugin, config?: unknown): Promise<void> {
    const owner = this.owner;
    if (owner.kind === "legacy") {
      // Retain the native boot path until independent parity acceptance.
      await owner.context.plugin(plugin, config);
      return;
    }
    const key = prefix + id;
    // Acquisition and failure cleanup are atomic in Core's ID lane. The lease
    // is bound to this generation, even if the lender replaces the ID later.
    const lease = await owner.runtime.acquire(key, plugin, config);
    owner.leases.push(lease);
    if (lease.status()?.phase !== "active") throw new Error(`Kernel service not active: ${id}`);
  }

  dispose(): Promise<void> {
    return this.disposal ??= Promise.resolve().then(async () => {
      const errors: unknown[] = [];
      try {
        const owner = this.owner;
        if (owner.kind === "legacy") {
          // Cordis 4.1 root disposal initiates a restart. Make this owned
          // root terminal before asynchronous cleanup can admit new effects.
          const drain = owner.context.fiber.dispose();
          owner.context.fiber.uid = null;
          await drain;
        } else {
          for (const lease of [...owner.leases].reverse()) {
            try { await lease.release(); } catch (error) { errors.push(error); }
          }
          if (owner.ownership === "owned") {
            try { await owner.runtime.dispose(); } catch (error) { errors.push(error); }
          }
        }
      } finally {
        roots.delete(this.context);
      }
      if (errors.length) throw new AggregateError(errors, "Kernel runtime cleanup failed");
    });
  }
}
