
export const LastGoodPhase = { Loading: "loading", Serving: "serving", Refusing: "refusing" } as const;
export type LastGoodPhase = (typeof LastGoodPhase)[keyof typeof LastGoodPhase];

export type LastGoodState<K, V, R> =
  | { readonly phase: typeof LastGoodPhase.Loading }
  | { readonly phase: typeof LastGoodPhase.Serving; readonly good: ReadonlyMap<K, V> }
  | { readonly phase: typeof LastGoodPhase.Refusing; readonly good: ReadonlyMap<K, V>; readonly refusals: ReadonlyMap<K, R> };

export type LastGoodRead<K, V, R> = { readonly good: ReadonlyMap<K, V>; readonly refused: ReadonlyMap<K, R> };

export function lastGoodStep<K, V, R>(state: LastGoodState<K, V, R>, read: LastGoodRead<K, V, R>, same: (held: V, next: V) => boolean = Object.is): LastGoodState<K, V, R> {
  const held: ReadonlyMap<K, V> = state.phase === LastGoodPhase.Loading ? new Map() : state.good;
  const good = new Map<K, V>();
  for (const [key, value] of read.good) {
    const had = held.get(key);
    good.set(key, had !== undefined && same(had, value) ? had : value);
  }
  for (const key of read.refused.keys()) {
    const had = held.get(key);
    if (had !== undefined && !good.has(key)) {
      good.set(key, had);
    }
  }
  return read.refused.size === 0
    ? { phase: LastGoodPhase.Serving, good }
    : { phase: LastGoodPhase.Refusing, good, refusals: new Map(read.refused) };
}

export interface ILastGoodOptions<K, V, R extends { readonly message: string }> {
  readonly announce: (refusal: R, key: K) => void;
  readonly same?: (held: V, next: V) => boolean;
  readonly memory?: number;
}

export class LastGoodSet<K, V, R extends { readonly message: string }> {
  private current: LastGoodState<K, V, R> = { phase: LastGoodPhase.Loading };

  private readonly told = new Map<string, true>();

  constructor(private readonly options: ILastGoodOptions<K, V, R>) {}

  get state(): LastGoodState<K, V, R> {
    return this.current;
  }

  get good(): ReadonlyMap<K, V> {
    return this.current.phase === LastGoodPhase.Loading ? new Map() : this.current.good;
  }

  apply(good: ReadonlyMap<K, V>): LastGoodState<K, V, R> {
    return this.read({ good, refused: new Map() });
  }

  refuse(refused: ReadonlyMap<K, R>): LastGoodState<K, V, R> {
    return this.read({ good: this.good, refused });
  }

  read(read: LastGoodRead<K, V, R>): LastGoodState<K, V, R> {
    this.current = lastGoodStep(this.current, read, this.options.same);
    this.announce(read);
    return this.current;
  }

  private announce(read: LastGoodRead<K, V, R>): void {
    const memory = this.options.memory ?? 256;
    for (const remembered of [...this.told.keys()]) {
      const key = remembered.slice(0, remembered.indexOf("\0"));
      if (![...read.refused.keys()].some((refused) => String(refused) === key)) {
        this.told.delete(remembered);
      }
    }
    for (const [key, refusal] of read.refused) {
      const id = `${String(key)}\0${refusal.message}`;
      if (this.told.has(id)) {
        continue;
      }
      this.told.set(id, true);
      while (this.told.size > memory) {
        this.told.delete(this.told.keys().next().value as string);
      }
      this.options.announce(refusal, key);
    }
  }
}
