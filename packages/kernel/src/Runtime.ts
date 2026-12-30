import { createRuntime, type Runtime } from "@snappylagoon/core";
import { Context, type Plugin } from "@deepseek-ai/cordis";

// One kernel owns these service names on a root. Other host effects are borrowed.
const roots = new WeakSet<Context>();
const prefix = "@agent-harness/kernel/";

type RuntimeOwner =
  | { kind: "shared"; runtime: Runtime; ownership: "owned" | "borrowed"; ids: string[] }
  | { kind: "legacy"; context: Context };

export class KernelRuntime {
  private readonly owner: RuntimeOwner;
  private disposal: Promise<void> | undefined;

  constructor(runtime?: Runtime | "legacy") {
    this.owner = runtime === "legacy"
      ? { kind: "legacy", context: new Context() }
      : { kind: "shared", runtime: runtime ?? createRuntime(), ownership: runtime === undefined ? "owned" : "borrowed", ids: [] };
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
    if (owner.runtime.status(key) !== undefined) throw new Error(`Core runtime ID already owned: ${key}`);
    // Core retains failed mounts so callers can retry. Include them in unwind.
    owner.ids.push(key);
    await owner.runtime.mount(key, plugin, config);
    if (owner.runtime.status(key)?.phase !== "active") throw new Error(`Kernel service not active: ${id}`);
  }

  dispose(): Promise<void> {
    return this.disposal ??= Promise.resolve().then(async () => {
      const errors: unknown[] = [];
      try {
        const owner = this.owner;
        if (owner.kind === "legacy") {
          await owner.context.fiber.dispose();
        } else {
          for (const id of [...owner.ids].reverse()) {
            try { await owner.runtime.unmount(id); } catch (error) { errors.push(error); }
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
