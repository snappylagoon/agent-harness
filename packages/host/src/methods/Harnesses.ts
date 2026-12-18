import { AiErrorCode, HarnessAvailability, HarnessId, TerminalShellKind, TerminalStatus, TerminalWaitReason, TerminalWaitUntil, type AiCaller } from "@agent-harness/core";
import { antigravityRuntime, codexRuntime, discoverAntigravityModels, discoverCodexModels } from "@agent-harness/harnesses";
import { AvailabilityEventKind, HARNESS_DESCRIPTORS, HarnessModelCache, HarnessProbe, UNPROBED, availabilityFlags, descriptorOf, type HarnessAvailabilityState, type HarnessModelDiscover, type HarnessModelList } from "@agent-harness/harnesses";

import { TerminalError } from "../terminals/Errors";
import { pickShell } from "../terminals/Shells";
import { admit, hostCreateTerminal, type CreateTerminalInput, type TerminalsState } from "./Terminals";

/**
 * `harnesses.status` (docs/HARNESSES.md, "Availability and probe"): which subscription harnesses this host can start. No gate beyond the
 * transport's authentication: the probe runs fixed read-only commands (version, login status) with a minimal env, so it needs no scope of its own.
 * `harnesses.sign_in` (step h2): opens a terminal that runs the harness's login command, then re-probes when that terminal ends. It runs a shell,
 * so it has the gate of `terminals.create` (terminals on, an operator).
 */

/** What `harness.availability_changed` carries (snake_case on the bus; the host adds `tenant`). `previous_state` is null before the first probe. */
export type HarnessAvailabilityChange = {
  readonly harness_id: HarnessId;
  readonly state: HarnessAvailability;
  readonly previous_state: HarnessAvailability | null;
  readonly probe_id: number;
};

/** Publishes one availability change on the bus (best effort); the host passes `publishHostEvent`. */
export type HarnessAnnouncer = (change: HarnessAvailabilityChange) => Promise<void>;

/** The terminal size of a sign-in terminal when the caller names none. */
const SIGN_IN_COLS = 120;
const SIGN_IN_ROWS = 30;
/** One wait on the login terminal; a longer login waits again. */
const SIGN_IN_WAIT_MS = 120_000;

/** The host's `harnesses` option. */
export type HarnessesOptions = {
  /** The probe; tests pass one with stub executables or a fake spawn. Default: one on the process PATH, made at first use. */
  readonly probe?: HarnessProbe;
  /** Model discovery seam. By default Codex uses app-server; injected probes remain offline unless discovery is supplied. */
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
  readonly installCommand: string;
  readonly loginCommand: string;
  readonly docsUrl: string;
  readonly canStart: boolean;
  readonly canSignIn: boolean;
  readonly canInstall: boolean;
  readonly probeId: number;
  /** When it was last probed; absent before the first probe. */
  readonly probedAt?: string;
};

/** The probe the host holds, and when each harness was last probed. Made at first use; nothing runs until a status call. */
export class HarnessesState {
  readonly #options: HarnessesOptions;
  #probe: HarnessProbe | null = null;
  #models: HarnessModelCache | null = null;
  readonly #probedAt = new Map<HarnessId, string>();
  readonly #inFlight = new Map<HarnessId, Promise<HarnessAvailabilityState>>();
  /** The state kind last announced per harness: a change is announced once, whichever probe brought it. */
  readonly #announced = new Map<HarnessId, HarnessAvailability>();
  /** The open sign-in terminal per harness: one login at a time. */
  readonly #logins = new Map<HarnessId, string>();
  /** The open install terminal per harness: one install at a time. */
  readonly #installs = new Map<HarnessId, string>();
  readonly #watchers = new Set<Promise<void>>();
  readonly #stopping = new AbortController();
  readonly #announce: HarnessAnnouncer | null;

  constructor(options: HarnessesOptions, announce: HarnessAnnouncer | null = null) {
    this.#options = options;
    this.#announce = announce;
  }

  /** Announces the state of `id` when its kind differs from the last one announced. */
  async #publish(id: HarnessId): Promise<void> {
    const state = this.probe.state(id);
    if (state.kind === UNPROBED || this.#announced.get(id) === state.kind) {
      return;
    }
    const previous = this.#announced.get(id) ?? null;
    this.#announced.set(id, state.kind);
    await this.#announce?.({ harness_id: id, state: state.kind, previous_state: previous, probe_id: state.probeId });
  }

  /** The state of `id`, probed first when it never was. */
  async stateOf(id: HarnessId): Promise<HarnessAvailabilityState> {
    if (this.probe.state(id).kind === UNPROBED) {
      await this.#run(id);
    }
    return this.probe.state(id);
  }

  /** The terminal of the login that is open for `id`, if any (checked against the registry by the caller). */
  loginTerminal(id: HarnessId): string | undefined {
    return this.#logins.get(id);
  }

  /** Remember the sign-in terminal of `id` and watch it: when it exits or is closed, probe again as `login_finished`. */
  watchLogin(id: HarnessId, terminalId: string, state: TerminalsState): void {
    this.#logins.set(id, terminalId);
    const watching = this.#watchLogin(id, terminalId, state).finally(() => this.#watchers.delete(watching));
    this.#watchers.add(watching);
  }

  async #watchLogin(id: HarnessId, terminalId: string, state: TerminalsState): Promise<void> {
    try {
      for (;;) {
        const waited = await state.registry.waitFor(terminalId, { until: TerminalWaitUntil.Exit, timeoutMs: SIGN_IN_WAIT_MS, signal: this.#stopping.signal });
        if (this.#stopping.signal.aborted) {
          return;
        }
        if (waited.reason === TerminalWaitReason.Exit) {
          break;
        }
      }
    } catch {
      // the terminal is already gone (closed before the wait began): the login is over
    }
    if (this.#logins.get(id) === terminalId) {
      this.#logins.delete(id);
    }
    if (this.#stopping.signal.aborted) {
      return;
    }
    // login_finished applies only from signed_out, and a stale probe id is ignored by the reducer
    await this.probe.probe(id, {}, AvailabilityEventKind.LoginFinished);
    this.#probedAt.set(id, new Date().toISOString());
    await this.#publish(id);
  }

  /** The terminal of the install that is open for `id`, if any (checked against the registry by the caller). */
  installTerminal(id: HarnessId): string | undefined {
    return this.#installs.get(id);
  }

  /** Remember the install terminal of `id` and watch it: when it exits or is closed, probe again as `probe_result`. */
  watchInstall(id: HarnessId, terminalId: string, state: TerminalsState): void {
    this.#installs.set(id, terminalId);
    const watching = this.#watchInstall(id, terminalId, state).finally(() => this.#watchers.delete(watching));
    this.#watchers.add(watching);
  }

  async #watchInstall(id: HarnessId, terminalId: string, state: TerminalsState): Promise<void> {
    try {
      for (;;) {
        const waited = await state.registry.waitFor(terminalId, { until: TerminalWaitUntil.Exit, timeoutMs: SIGN_IN_WAIT_MS, signal: this.#stopping.signal });
        if (this.#stopping.signal.aborted) {
          return;
        }
        if (waited.reason === TerminalWaitReason.Exit) {
          break;
        }
      }
    } catch {
      // the terminal is already gone (closed before the wait began): the install is over
    }
    if (this.#installs.get(id) === terminalId) {
      this.#installs.delete(id);
    }
    if (this.#stopping.signal.aborted) {
      return;
    }
    await this.probe.probe(id, {}, AvailabilityEventKind.ProbeResult);
    this.#probedAt.set(id, new Date().toISOString());
    await this.#publish(id);
  }

  /** The host stops: the login watchers end without a probe. */
  async stop(): Promise<void> {
    this.#stopping.abort();
    await Promise.allSettled([...this.#watchers]);
  }

  get probe(): HarnessProbe {
    this.#probe ??= this.#options.probe ?? new HarnessProbe();
    return this.#probe;
  }

  get models(): HarnessModelCache {
    this.#models ??= new HarnessModelCache(
      this.#options.discover ??
        (this.#options.probe === undefined
          ? (id) =>
              id === HarnessId.Codex
                ? discoverCodexModels()
                : id === HarnessId.Antigravity
                  ? discoverAntigravityModels()
                  : Promise.resolve(null)
          : undefined),
    );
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
      running = this.probe.probe(id).then(async (state) => {
        this.#probedAt.set(id, new Date().toISOString());
        await this.#publish(id);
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
    const probedAt = this.#probedAt.get(id);
    return {
      harnessId: id,
      name: descriptor.displayName,
      state: wireState,
      version: "version" in state ? state.version : "found" in state ? state.found : null,
      minimumVersion: descriptor.minimumVersion,
      recordedVersion: descriptor.recordedVersion,
      installHint: descriptor.installHint,
      installCommand: descriptor.installArgv.join(" "),
      loginCommand: [descriptor.executable, ...descriptor.loginArgv].join(" "),
      docsUrl: descriptor.docsUrl,
      canStart: flags.canStart,
      canSignIn: flags.canSignIn,
      canInstall: flags.canInstall,
      probeId: state.probeId,
      ...(probedAt === undefined ? {} : { probedAt }),
    };
  }
}

export function hostHarnessesStatus(state: HarnessesState, input: { readonly caller: AiCaller; readonly refresh?: boolean | undefined; readonly harnessId?: HarnessId | undefined }): Promise<{ readonly harnesses: readonly HarnessStatusView[] }> {
  const ids = input.harnessId === undefined ? HARNESS_DESCRIPTORS.map((d) => d.id) : [input.harnessId];
  return state.status(ids, input.refresh === true).then((harnesses) => ({ harnesses }));
}

export type SignInInput = { readonly caller: AiCaller; readonly harnessId: HarnessId; readonly cols?: number | undefined; readonly rows?: number | undefined };
export type SignInResult = { readonly harnessId: HarnessId; readonly terminalId: string; readonly command: string };

/** The one line the sign-in terminal gets: the login command, then `exit` so the shell (and the terminal) ends with the login. */
function loginLine(command: string, shellKind: TerminalShellKind): string {
  return `${command}${shellKind === TerminalShellKind.Cmd ? " & " : "; "}exit`;
}

/**
 * `harnesses.sign_in`: open one terminal that runs the login command of a `signed_out` harness and watch it. Gate: terminals on and an operator
 * (`terminals_not_configured`, `session_forbidden`). A harness with no login command (`harness_no_login_command`) or in any other state
 * (`harness_not_signed_out`) is refused. A second call while that login's terminal is open answers the same terminal.
 */
export async function hostHarnessesSignIn(host: Parameters<typeof hostCreateTerminal>[0], harnesses: HarnessesState, terminals: TerminalsState | null, input: SignInInput): Promise<SignInResult> {
  const ready = admit(host, terminals, input.caller);
  const descriptor = descriptorOf(input.harnessId);
  if (descriptor.loginArgv.length === 0) {
    throw new TerminalError(AiErrorCode.HarnessNoLoginCommand, `${descriptor.displayName} has no separate login command: it signs in on first run`, { harness_id: input.harnessId });
  }
  const command = [descriptor.executable, ...descriptor.loginArgv].join(" ");
  const open = harnesses.loginTerminal(input.harnessId);
  if (open !== undefined) {
    try {
      if (ready.registry.get(open).status === TerminalStatus.Running) {
        return { harnessId: input.harnessId, terminalId: open, command };
      }
    } catch {
      // closed meanwhile: start a new one
    }
  }
  const state = await harnesses.stateOf(input.harnessId);
  if (state.kind !== HarnessAvailability.SignedOut) {
    throw new TerminalError(AiErrorCode.HarnessNotSignedOut, `${descriptor.displayName} is ${state.kind === UNPROBED ? "not probed" : state.kind}: sign in is for a signed out harness`, { harness_id: input.harnessId, state: state.kind });
  }
  const runtimeEnv =
    input.harnessId === HarnessId.Codex
      ? codexRuntime().env
      : input.harnessId === HarnessId.Antigravity
        ? antigravityRuntime().env
        : undefined;
  const create: CreateTerminalInput = { caller: input.caller, cols: input.cols ?? SIGN_IN_COLS, rows: input.rows ?? SIGN_IN_ROWS, title: `${descriptor.displayName} sign in`, ...(runtimeEnv === undefined ? {} : { runtimeEnv }) };
  const terminal = await hostCreateTerminal(host, ready, create);
  const shell = pickShell(await ready.shells(), terminal.shell);
  ready.registry.input(terminal.id, new TextEncoder().encode(`${loginLine(command, shell.kind)}\r`));
  harnesses.watchLogin(input.harnessId, terminal.id, ready);
  return { harnessId: input.harnessId, terminalId: terminal.id, command };
}

export type InstallInput = SignInInput;
export type InstallResult = SignInResult;

/**
 * `harnesses.install`: open one terminal that runs the install command of a `missing` or `outdated` harness and watch it.
 * Gate: terminals on and an operator (`terminals_not_configured`, `session_forbidden`). A harness with no CLI install command
 * (`harness_no_install_command`) or in any other state (`harness_not_installable`) is refused. A second call while that
 * install's terminal is open answers the same terminal.
 */
export async function hostHarnessesInstall(host: Parameters<typeof hostCreateTerminal>[0], harnesses: HarnessesState, terminals: TerminalsState | null, input: InstallInput): Promise<InstallResult> {
  const ready = admit(host, terminals, input.caller);
  const descriptor = descriptorOf(input.harnessId);
  if (descriptor.installArgv.length === 0) {
    throw new TerminalError(AiErrorCode.HarnessNoInstallCommand, `${descriptor.displayName} has no CLI install command: follow its install guide`, { harness_id: input.harnessId });
  }
  const command = descriptor.installArgv.join(" ");
  const open = harnesses.installTerminal(input.harnessId);
  if (open !== undefined) {
    try {
      if (ready.registry.get(open).status === TerminalStatus.Running) {
        return { harnessId: input.harnessId, terminalId: open, command };
      }
    } catch {
      // closed meanwhile: start a new one
    }
  }
  const state = await harnesses.stateOf(input.harnessId);
  if (!availabilityFlags(state).canInstall) {
    throw new TerminalError(AiErrorCode.HarnessNotInstallable, `${descriptor.displayName} is ${state.kind === UNPROBED ? "not probed" : state.kind}: install is for a missing or outdated harness`, { harness_id: input.harnessId, state: state.kind });
  }
  const runtimeEnv =
    input.harnessId === HarnessId.Codex
      ? codexRuntime().env
      : input.harnessId === HarnessId.Antigravity
        ? antigravityRuntime().env
        : undefined;
  const create: CreateTerminalInput = { caller: input.caller, cols: input.cols ?? SIGN_IN_COLS, rows: input.rows ?? SIGN_IN_ROWS, title: `Install ${descriptor.displayName}`, ...(runtimeEnv === undefined ? {} : { runtimeEnv }) };
  const terminal = await hostCreateTerminal(host, ready, create);
  const shell = pickShell(await ready.shells(), terminal.shell);
  ready.registry.input(terminal.id, new TextEncoder().encode(`${loginLine(command, shell.kind)}\r`));
  harnesses.watchInstall(input.harnessId, terminal.id, ready);
  return { harnessId: input.harnessId, terminalId: terminal.id, command };
}

export function hostHarnessesModels(state: HarnessesState, input: { readonly caller: AiCaller; readonly refresh?: boolean | undefined; readonly harnessId?: HarnessId | undefined }): Promise<{ readonly harnesses: readonly HarnessModelList[] }> {
  const ids = input.harnessId === undefined ? HARNESS_DESCRIPTORS.map((d) => d.id) : [input.harnessId];
  return state.modelLists(ids, input.refresh === true).then((harnesses) => ({ harnesses }));
}
