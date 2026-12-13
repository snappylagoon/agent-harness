// "Keep the last good version, refuse the bad one", once. The commands, skills, models and prompts directory plugins all read a folder
// of files, serve the ones that read, keep serving the last good version of a file that no longer reads, and say so once. This is the
// one machine for it (docs/PLUGINS.md, "Directory plugins"); each plugin gives it what it read and an `announce` for a new refusal.

/** `loading` before the first read; `serving` when the last read had no refusal; `refusing` when it had (the refused keys keep their last good value). */
export const LastGoodPhase = { Loading: "loading", Serving: "serving", Refusing: "refusing" } as const;
export type LastGoodPhase = (typeof LastGoodPhase)[keyof typeof LastGoodPhase];

export type LastGoodState<K, V, R> =
  | { readonly phase: typeof LastGoodPhase.Loading }
  | { readonly phase: typeof LastGoodPhase.Serving; readonly good: ReadonlyMap<K, V> }
  | { readonly phase: typeof LastGoodPhase.Refusing; readonly good: ReadonlyMap<K, V>; readonly refusals: ReadonlyMap<K, R> };

/**
 * One read of the source. `good` holds what read; `refused` what did not (with why). A key in neither is gone from the source and
 * leaves the set; a refused key keeps its last good value, if it had one.
 */
export type LastGoodRead<K, V, R> = { readonly good: ReadonlyMap<K, V>; readonly refused: ReadonlyMap<K, R> };

/** The one transition: (state, read) to the next state. A value `same` as the one held keeps the held object (so a registry is not touched). */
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
  /** Called once for each refusal that is new: the plugin emits its event and writes the console line. */
  readonly announce: (refusal: R, key: K) => void;
  /** Whether two values of a key are the same version (default: the same object). */
  readonly same?: (held: V, next: V) => boolean;
  /** How many refusals are remembered, oldest forgotten first (default 256): the memory is bounded however long the folder is edited. */
  readonly memory?: number;
}

/**
 * The set a directory plugin serves. `read` takes what one pass over the source found and returns the good set; a refusal is
 * announced only if the same key was not already refused with the same message (a file fixed and then broken again is announced again).
 */
export class LastGoodSet<K, V, R extends { readonly message: string }> {
  private current: LastGoodState<K, V, R> = { phase: LastGoodPhase.Loading };

  /** What was announced: key and message, oldest first. */
  private readonly told = new Map<string, true>();

  constructor(private readonly options: ILastGoodOptions<K, V, R>) {}

  get state(): LastGoodState<K, V, R> {
    return this.current;
  }

  /** The last good value of each key. */
  get good(): ReadonlyMap<K, V> {
    return this.current.phase === LastGoodPhase.Loading ? new Map() : this.current.good;
  }

  /** Everything read; nothing refused. */
  apply(good: ReadonlyMap<K, V>): LastGoodState<K, V, R> {
    return this.read({ good, refused: new Map() });
  }

  /** Nothing read, these refused: the last good set stays. Keys not named are kept too (the source could not be read, not "gone"). */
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
    // a key that read, or is gone, is forgotten: broken the same way later, it is told again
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
