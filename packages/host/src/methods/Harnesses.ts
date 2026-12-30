import { AiErrorCode, HarnessAvailability, HarnessId, TerminalShellKind, TerminalStatus, TerminalWaitReason, TerminalWaitUntil, type AiCaller } from "@agent-harness/core";
import { antigravityRuntime, claudeCliRuntime, codexRuntime, discoverAntigravityModels, discoverClaudeModels, discoverCodexModels, discoverOpenCodeModels, cliRuntime, CliName } from "@agent-harness/harnesses";
import { AvailabilityEventKind, HARNESS_DESCRIPTORS, HarnessModelCache, HarnessProbe, UNPROBED, availabilityFlags, descriptorOf, type HarnessAvailabilityState, type HarnessDescriptor, type HarnessModelDiscover, type HarnessModelList } from "@agent-harness/harnesses";

import { processWindowsEnvironment } from "@agent-harness/agent";
import { TerminalError } from "../terminals/Errors";
import { pickShell } from "../terminals/Shells";
import { admit, hostCreateTerminal, type CreateTerminalInput, type TerminalsState } from "./Terminals";


export type HarnessAvailabilityChange = {
  readonly harness_id: HarnessId;
  readonly state: HarnessAvailability;
  readonly previous_state: HarnessAvailability | null;
  readonly probe_id: number;
};

export type HarnessAnnouncer = (change: HarnessAvailabilityChange) => Promise<void>;

const SIGN_IN_COLS = 120;
const SIGN_IN_ROWS = 30;
const SIGN_IN_WAIT_MS = 120_000;

export type HarnessesOptions = {
  readonly probe?: HarnessProbe;
  readonly discover?: HarnessModelDiscover;
};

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
  readonly probedAt?: string;
};

function installArgvOf(descriptor: HarnessDescriptor, state: HarnessAvailabilityState): readonly string[] {
  return state.kind === HarnessAvailability.Outdated ? (descriptor.updateArgv ?? descriptor.installArgv) : descriptor.installArgv;
}

/** What a sign-in or install terminal of a harness adds to its environment, so the CLI is found. */
function terminalRuntimeEnv(id: HarnessId): Readonly<Record<string, string>> | undefined {
  switch (id) {
    case HarnessId.Codex: return codexRuntime().env;
    case HarnessId.OpenCode: return cliRuntime(CliName.OpenCode).env;
    case HarnessId.Antigravity: return antigravityRuntime().env;
    case HarnessId.ClaudeCode: {
      const key = Object.keys(processWindowsEnvironment()).find((name) => name.toLowerCase() === "path") ?? "PATH";
      return { [key]: claudeCliRuntime().env.PATH ?? "" };
    }
    default: return undefined;
  }
}

export class HarnessesState {
  readonly #options: HarnessesOptions;
  #probe: HarnessProbe | null = null;
  #models: HarnessModelCache | null = null;
  readonly #probedAt = new Map<HarnessId, string>();
  readonly #inFlight = new Map<HarnessId, Promise<HarnessAvailabilityState>>();
  readonly #announced = new Map<HarnessId, HarnessAvailability>();
  readonly #logins = new Map<HarnessId, string>();
  readonly #installs = new Map<HarnessId, string>();
  readonly #watchers = new Set<Promise<void>>();
  readonly #stopping = new AbortController();
  readonly #announce: HarnessAnnouncer | null;

  constructor(options: HarnessesOptions, announce: HarnessAnnouncer | null = null) {
    this.#options = options;
    this.#announce = announce;
  }

  async #publish(id: HarnessId): Promise<void> {
    const state = this.probe.state(id);
    if (state.kind === UNPROBED || this.#announced.get(id) === state.kind) {
      return;
    }
    const previous = this.#announced.get(id) ?? null;
    this.#announced.set(id, state.kind);
    await this.#announce?.({ harness_id: id, state: state.kind, previous_state: previous, probe_id: state.probeId });
  }

  async stateOf(id: HarnessId): Promise<HarnessAvailabilityState> {
    if (this.probe.state(id).kind === UNPROBED) {
      await this.#run(id);
    }
    return this.probe.state(id);
  }

  loginTerminal(id: HarnessId): string | undefined {
    return this.#logins.get(id);
  }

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
    }
    if (this.#logins.get(id) === terminalId) {
      this.#logins.delete(id);
    }
    if (this.#stopping.signal.aborted) {
      return;
    }
    await this.probe.probe(id, {}, AvailabilityEventKind.LoginFinished);
    this.#probedAt.set(id, new Date().toISOString());
    await this.#publish(id);
  }

  installTerminal(id: HarnessId): string | undefined {
    return this.#installs.get(id);
  }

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
                  : id === HarnessId.OpenCode ? discoverOpenCodeModels()
                  : id === HarnessId.ClaudeCode ? discoverClaudeModels() : Promise.resolve(null)
          : undefined),
    );
    return this.#models;
  }

  async modelLists(ids: readonly HarnessId[], refresh: boolean): Promise<HarnessModelList[]> {
    await this.status(ids, refresh);
    return Promise.all(ids.map((id) => this.models.list(id, this.probe.state(id))));
  }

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
    const wireState = state.kind === UNPROBED ? HarnessAvailability.Missing : state.kind;
    const probedAt = this.#probedAt.get(id);
    return {
      harnessId: id,
      name: descriptor.displayName,
      state: wireState,
      version: "version" in state ? state.version : "found" in state ? state.found : null,
      minimumVersion: descriptor.minimumVersion,
      recordedVersion: descriptor.recordedVersion,
      installHint: state.kind === HarnessAvailability.Outdated && descriptor.updateArgv !== undefined ? descriptor.updateArgv.join(" ") : descriptor.installHint,
      installCommand: installArgvOf(descriptor, state).join(" "),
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

function loginLine(command: string, shellKind: TerminalShellKind): string {
  return `${command}${shellKind === TerminalShellKind.Cmd ? " & " : "; "}exit`;
}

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
    }
  }
  const state = await harnesses.stateOf(input.harnessId);
  if (state.kind !== HarnessAvailability.SignedOut) {
    throw new TerminalError(AiErrorCode.HarnessNotSignedOut, `${descriptor.displayName} is ${state.kind === UNPROBED ? "not probed" : state.kind}: sign in is for a signed out harness`, { harness_id: input.harnessId, state: state.kind });
  }
  const runtimeEnv = terminalRuntimeEnv(input.harnessId);
  const create: CreateTerminalInput = { caller: input.caller, cols: input.cols ?? SIGN_IN_COLS, rows: input.rows ?? SIGN_IN_ROWS, title: `${descriptor.displayName} sign in`, ...(runtimeEnv === undefined ? {} : { runtimeEnv }) };
  const terminal = await hostCreateTerminal(host, ready, create);
  const shell = pickShell(await ready.shells(), terminal.shell);
  ready.registry.input(terminal.id, new TextEncoder().encode(`${loginLine(command, shell.kind)}\r`));
  harnesses.watchLogin(input.harnessId, terminal.id, ready);
  return { harnessId: input.harnessId, terminalId: terminal.id, command };
}

export type InstallInput = SignInInput;
export type InstallResult = SignInResult;

export async function hostHarnessesInstall(host: Parameters<typeof hostCreateTerminal>[0], harnesses: HarnessesState, terminals: TerminalsState | null, input: InstallInput): Promise<InstallResult> {
  const ready = admit(host, terminals, input.caller);
  const descriptor = descriptorOf(input.harnessId);
  if (descriptor.installArgv.length === 0) {
    throw new TerminalError(AiErrorCode.HarnessNoInstallCommand, `${descriptor.displayName} has no CLI install command: follow its install guide`, { harness_id: input.harnessId });
  }
  let command = descriptor.installArgv.join(" ");
  const open = harnesses.installTerminal(input.harnessId);
  if (open !== undefined) {
    try {
      if (ready.registry.get(open).status === TerminalStatus.Running) {
        return { harnessId: input.harnessId, terminalId: open, command };
      }
    } catch {
    }
  }
  const state = await harnesses.stateOf(input.harnessId);
  if (!availabilityFlags(state).canInstall) {
    throw new TerminalError(AiErrorCode.HarnessNotInstallable, `${descriptor.displayName} is ${state.kind === UNPROBED ? "not probed" : state.kind}: install is for a missing or outdated harness`, { harness_id: input.harnessId, state: state.kind });
  }
  command = installArgvOf(descriptor, state).join(" ");
  const runtimeEnv = terminalRuntimeEnv(input.harnessId);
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
