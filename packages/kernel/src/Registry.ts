import { Service } from "@deepseek-ai/cordis";
import type { Context } from "@deepseek-ai/cordis";

export interface IRegistryChange {
  readonly registry: string;
  readonly kind: "added" | "removed" | "changed";
  readonly id: string;
}

export interface IRegistryRow<T> {
  readonly id: string;
  readonly entry: T;
  readonly owner?: string;
}

export type RegisterGate = (registry: string, owner: string, entry?: unknown) => void;

const gates = new WeakMap<Context, RegisterGate>();

export function setRegisterGate(root: Context, gate: RegisterGate): () => void {
  const previous = gates.get(root);
  gates.set(root, gate);
  return () => {
    if (gates.get(root) !== gate) return;
    if (previous === undefined) gates.delete(root);
    else gates.set(root, previous);
  };
}

export class DuplicateEntryError extends Error {
  constructor(
    readonly registry: string,
    readonly id: string,
  ) {
    super(`duplicate id "${id}" in registry "${registry}": it is already registered`);
    this.name = "DuplicateEntryError";
  }
}

export class Registry<T> extends Service {
  private readonly rows = new Map<string, T>();

  private readonly owners = new Map<string, string>();

  private counter = 0;

  constructor(ctx: Context, key: string) {
    super(ctx, key);
  }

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

  get revision(): number {
    return this.counter;
  }

  protected changed(kind: IRegistryChange["kind"], id: string): void {
    this.counter += 1;
    this.ctx.emit("registry/changed", { registry: this.name, kind, id });
  }
}
