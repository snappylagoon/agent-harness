import { Service } from "@deepseek-ai/cordis";
import type { Context } from "@deepseek-ai/cordis";

/** What `registry/changed` carries. */
export interface IRegistryChange {
  /** The service key of the registry (`tools`, `models`, ...). */
  readonly registry: string;
  readonly kind: "added" | "removed" | "changed";
  readonly id: string;
}

/** A row of `list()`. */
export interface IRegistryRow<T> {
  readonly id: string;
  readonly entry: T;
  /** The config row (plugin id) that contributed it, when it was registered from a mounted plugin. */
  readonly owner?: string;
}

/** Asked before an entry is added for a plugin (`owner` is the plugin id, `entry` what is added): it throws to refuse. The kernel sets it for the capability check. */
export type RegisterGate = (registry: string, owner: string, entry?: unknown) => void;

const gates = new WeakMap<Context, RegisterGate>();

/** Set the gate of a root context (the kernel does this once). */
export function setRegisterGate(root: Context, gate: RegisterGate): void {
  gates.set(root, gate);
}

/** Raised for a second registration of one id; names the registry and the id. */
export class DuplicateEntryError extends Error {
  constructor(
    readonly registry: string,
    readonly id: string,
  ) {
    super(`duplicate id "${id}" in registry "${registry}": it is already registered`);
    this.name = "DuplicateEntryError";
  }
}

/**
 * A service that many plugins contribute to. Cordis allows one provider per service key, so a seam with many contributors
 * (every tool, every model) is a registry: one plugin provides the registry, and the others inject it and `register`.
 *
 * `register(id, entry, ctx)` ties the entry to the contributing plugin's context: when that plugin is disposed (unmounted,
 * reloaded, replaced) the entry is removed, with no code in the plugin. A duplicate id is refused with
 * {@link DuplicateEntryError}. Every change emits `registry/changed`.
 */
export class Registry<T> extends Service {
  private readonly rows = new Map<string, T>();

  private readonly owners = new Map<string, string>();

  private counter = 0;

  constructor(ctx: Context, key: string) {
    super(ctx, key);
  }

  /** Add an entry under `id` for the lifetime of `ctx` (the contributing plugin's context). Returns an early remover. */
  register(id: string, entry: T, ctx: Context): () => void {
    const owner = (ctx.fiber as { entry?: { id: string } }).entry?.id;
    if (owner !== undefined) {
      gates.get(this.ctx.root)?.(this.name, owner, entry);
    }
    if (this.rows.has(id)) {
      throw new DuplicateEntryError(this.name, id);
    }
    this.rows.set(id, entry);
    if (owner !== undefined) {
      this.owners.set(id, owner);
    }
    this.changed("added", id);
    let removed = false;
    const remove = (): void => {
      if (removed) {
        return;
      }
      removed = true;
      if (this.rows.get(id) === entry) {
        this.rows.delete(id);
        this.owners.delete(id);
        this.changed("removed", id);
      }
    };
    ctx.effect(() => remove);
    return remove;
  }

  get(id: string): T | undefined {
    return this.rows.get(id);
  }

  has(id: string): boolean {
    return this.rows.has(id);
  }

  /** Like `get`, but a missing id is an error that says what is registered. */
  require(id: string): T {
    const found = this.rows.get(id);
    if (found === undefined) {
      throw new Error(`"${id}" is not registered in "${this.name}" (registered: ${[...this.rows.keys()].join(", ") || "none"})`);
    }
    return found;
  }

  list(): IRegistryRow<T>[] {
    return [...this.rows].map(([id, entry]) => {
      const owner = this.owners.get(id);
      return owner === undefined ? { id, entry } : { id, entry, owner };
    });
  }

  ids(): string[] {
    return [...this.rows.keys()];
  }

  /** Grows by one on every add and removal: a cache keyed on it knows when the registry changed. */
  get revision(): number {
    return this.counter;
  }

  protected changed(kind: IRegistryChange["kind"], id: string): void {
    this.counter += 1;
    this.ctx.emit("registry/changed", { registry: this.name, kind, id });
  }
}
