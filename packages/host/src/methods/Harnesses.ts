import { HarnessAvailability, type AiCaller, type HarnessId } from "@agent-harness/core";
import { HARNESS_DESCRIPTORS, HarnessModelCache, HarnessProbe, UNPROBED, availabilityFlags, descriptorOf, type HarnessAvailabilityState, type HarnessModelDiscover, type HarnessModelList } from "@agent-harness/harnesses";

/**
 * `harnesses.status` (docs/HARNESSES.md, "Availability and probe"): which subscription harnesses this host can start. No gate beyond the
 * transport's authentication: the probe runs fixed read-only commands (version, login status) with a minimal env, so it needs no scope of its own.
 */

/** The host's `harnesses` option. */
export type HarnessesOptions = {
  /** The probe; tests pass one with stub executables or a fake spawn. Default: one on the process PATH, made at first use. */
  readonly probe?: HarnessProbe;
  /** The model discovery seam (steps h4 and h5 fill it for ACP harnesses); default: none, so the descriptor lists answer. */
  readonly discover?: HarnessModelDiscover;
};

/** One harness as `harnesses.status` lists it. */
export type HarnessStatusView = {
  readonly harnessId: HarnessId;
  readonly name: string;
  readonly state: HarnessAvailability;
  readonly version: string | null;
  readonly minimumVersion: string;
  readonly recordedVersion: string;
  readonly installHint: string;
  readonly loginCommand: string;
  readonly docsUrl: string;
  readonly canStart: boolean;
  readonly canSignIn: boolean;
  readonly canInstall: boolean;
  readonly probeId: number;
  readonly probedAt: string | null;
};

/** The probe the host holds, and when each harness was last probed. Made at first use; nothing runs until a status call. */
export class HarnessesState {
  readonly #options: HarnessesOptions;
  #probe: HarnessProbe | null = null;
  #models: HarnessModelCache | null = null;
  readonly #probedAt = new Map<HarnessId, string>();
  readonly #inFlight = new Map<HarnessId, Promise<HarnessAvailabilityState>>();

  constructor(options: HarnessesOptions) {
    this.#options = options;
  }

  get probe(): HarnessProbe {
    this.#probe ??= this.#options.probe ?? new HarnessProbe();
    return this.#probe;
  }

  get models(): HarnessModelCache {
    this.#models ??= new HarnessModelCache(this.#options.discover);
    return this.#models;
  }

  /** The models of each harness: shares the status call (and its probe), then the cache keyed by probe id. */
  async modelLists(ids: readonly HarnessId[], refresh: boolean): Promise<HarnessModelList[]> {
    await this.status(ids, refresh);
    return Promise.all(ids.map((id) => this.models.list(id, this.probe.state(id))));
  }

  /** One probe per harness at a time: a call that arrives while one runs shares it. */
  #run(id: HarnessId): Promise<HarnessAvailabilityState> {
    let running = this.#inFlight.get(id);
    if (running === undefined) {
      running = this.probe.probe(id).then((state) => {
        this.#probedAt.set(id, new Date().toISOString());
        return state;
      });
      this.#inFlight.set(id, running);
      const clear = (): void => {
        this.#inFlight.delete(id);
      };
      running.then(clear, clear);
    }
    return running;
  }

  async status(ids: readonly HarnessId[], refresh: boolean): Promise<HarnessStatusView[]> {
    const views: HarnessStatusView[] = [];
    await Promise.all(ids.map((id) => (refresh || this.probe.state(id).kind === UNPROBED ? this.#run(id) : Promise.resolve())));
    for (const id of ids) {
      views.push(this.#view(id, this.probe.state(id)));
    }
    return views;
  }

  #view(id: HarnessId, state: HarnessAvailabilityState): HarnessStatusView {
    const descriptor = descriptorOf(id);
    const flags = availabilityFlags(state);
    // `unprobed` is not a wire value: a call probes first, so it only shows when a probe could not be applied; read it as missing.
    const wireState = state.kind === UNPROBED ? HarnessAvailability.Missing : state.kind;
    return {
      harnessId: id,
      name: descriptor.displayName,
      state: wireState,
      version: "version" in state ? state.version : "found" in state ? state.found : null,
      minimumVersion: descriptor.minimumVersion,
      recordedVersion: descriptor.recordedVersion,
      installHint: descriptor.installHint,
      loginCommand: [descriptor.executable, ...descriptor.loginArgv].join(" "),
      docsUrl: descriptor.docsUrl,
      canStart: flags.canStart,
      canSignIn: flags.canSignIn,
      canInstall: flags.canInstall,
      probeId: state.probeId,
      probedAt: this.#probedAt.get(id) ?? null,
    };
  }
}

export function hostHarnessesStatus(state: HarnessesState, input: { readonly caller: AiCaller; readonly refresh?: boolean | undefined; readonly harnessId?: HarnessId | undefined }): Promise<{ readonly harnesses: readonly HarnessStatusView[] }> {
  const ids = input.harnessId === undefined ? HARNESS_DESCRIPTORS.map((d) => d.id) : [input.harnessId];
  return state.status(ids, input.refresh === true).then((harnesses) => ({ harnesses }));
}

export function hostHarnessesModels(state: HarnessesState, input: { readonly caller: AiCaller; readonly refresh?: boolean | undefined; readonly harnessId?: HarnessId | undefined }): Promise<{ readonly harnesses: readonly HarnessModelList[] }> {
  const ids = input.harnessId === undefined ? HARNESS_DESCRIPTORS.map((d) => d.id) : [input.harnessId];
  return state.modelLists(ids, input.refresh === true).then((harnesses) => ({ harnesses }));
}
