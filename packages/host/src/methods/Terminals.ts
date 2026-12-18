import { mkdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

import { WORKSPACES_ENV } from "@agent-harness/agent";
import { AiErrorCode, TerminalIntent, TerminalOpener, TerminalRestore } from "@agent-harness/core";
import type { AgentTerminalPort, AgentTerminalView, AiCaller, TerminalStatus } from "@agent-harness/core";
import { SessionForbidden } from "@agent-harness/sessions/services";

import type { IHost } from "../Host";
import { BunPtyDriver } from "../terminals/BunPtyDriver";
import { resolveTerminalCwd } from "../terminals/Cwd";
import { TerminalError } from "../terminals/Errors";
import type { PtyDriver } from "../terminals/PtyDriver";
import { TerminalRegistry } from "../terminals/Registry";
import type { TerminalChangeItem, TerminalRegistryOptions, TerminalStreamItem, TerminalView } from "../terminals/Registry";
import { detectShells, loadWslDistros, pickShell, processShellProbe } from "../terminals/Shells";
import type { DetectedShell, ShellProbe } from "../terminals/Shells";
import { isOperator } from "./Admin";

/**
 * The host's methods of terminals (docs/specs/DOCK_WORKSPACE_PLAN.md, 5.3 and 7). A terminal is a shell, so the gate is strict: the host option
 * `terminals.enabled` must be on (else `terminals_not_configured`), the caller must be an operator, and a chat or project named must be one
 * the caller may use. The scope `terminals:run` / `terminals:read` is checked by the transport before the call gets here.
 */

/** The host's `terminals` option. Off (or absent): every method answers `terminals_not_configured`. */
export type TerminalsOptions = {
  /** Default false. The desktop sidecar turns it on; a host reachable by others leaves it off. */
  readonly enabled?: boolean;
  /** The pty driver (default `BunPtyDriver`): a test passes `FakePtyDriver`. */
  readonly driver?: PtyDriver;
  /** What the shell detection reads of the machine (default the real one). */
  readonly probe?: ShellProbe;
  /** Registry limits and timings (tests shorten them). */
  readonly registry?: Partial<Omit<TerminalRegistryOptions, "driver">>;
};

/** The registry and the shells of one host; made when the first terminal method runs and `terminals.enabled` is on. */
export class TerminalsState {
  readonly registry: TerminalRegistry;
  private found: readonly DetectedShell[] | null = null;

  constructor(
    private readonly options: TerminalsOptions,
    readonly workspacesBase: string,
  ) {
    this.registry = new TerminalRegistry({ driver: options.driver ?? new BunPtyDriver(), ...options.registry });
  }

  async shells(): Promise<readonly DetectedShell[]> {
    if (this.found === null) {
      // the WSL list is one `wsl.exe` call: it is read once, without blocking the event loop, before the probe is used
      if (this.options.probe === undefined) await loadWslDistros();
      this.found = detectShells(this.options.probe ?? processShellProbe());
    }
    return this.found;
  }
}

/** The base folder of the chats' folders, else `Documents/Agent Harness`: the default folder of a terminal that has no chat or project. */
export function workspacesBaseOf(option: string | undefined): string {
  return resolve(option ?? (process.env[WORKSPACES_ENV] === undefined || process.env[WORKSPACES_ENV] === "" ? join(homedir(), "Documents", "Agent Harness") : (process.env[WORKSPACES_ENV] as string)));
}

type TerminalsHost = Pick<IHost, "kernel" | "getSession" | "getProject" | "sessionWorkspace" | "getSessionProject" | "sessionReach">;

export type CallerInput = { readonly caller: AiCaller };

/** The state when the gate is open and the caller may; the refusals otherwise. */
export function admit(host: Pick<IHost, "kernel">, state: TerminalsState | null, caller: AiCaller): TerminalsState {
  if (state === null) {
    throw new TerminalError(AiErrorCode.TerminalsNotConfigured, "this host does not run terminals: turn terminals.enabled on");
  }
  if (!isOperator(host, caller)) {
    throw new SessionForbidden("session_forbidden", "terminals are for an operator of the host");
  }
  return state;
}

export type CreateTerminalInput = CallerInput & {
  readonly cwd?: string;
  readonly sessionId?: string;
  readonly projectId?: string;
  readonly shell?: string;
  readonly cols: number;
  readonly rows: number;
  readonly title?: string;
  readonly idempotencyKey?: string;
  /** The agent opens it (`hostAgentTerminals`): `opener: agent`, owned by that chat, with the environment of the agent's shell tool. */
  readonly opener?: TerminalOpener;
  readonly ownerSessionId?: string;
  readonly agentEnv?: boolean;
  /** Host-owned launch references; not exposed by the terminal wire method. */
  readonly runtimeEnv?: Readonly<Record<string, string>>;
};

function ensureFolder(path: string): void {
  mkdirSync(path, { recursive: true });
  if (!statSync(path).isDirectory()) {
    throw new Error("it is not a folder");
  }
}

export async function hostCreateTerminal(host: TerminalsHost, state: TerminalsState | null, input: CreateTerminalInput): Promise<TerminalView> {
  const { caller } = input;
  const ready = admit(host, state, caller);
  if (input.sessionId !== undefined) {
    await host.getSession({ caller, sessionId: input.sessionId });
  }
  const project = input.projectId === undefined ? null : (await host.getProject({ caller, projectId: input.projectId })).project;
  const shell = pickShell(await ready.shells(), input.shell);
  const where = await resolveTerminalCwd(
    { ...(input.cwd === undefined ? {} : { cwd: input.cwd }), ...(input.sessionId === undefined ? {} : { sessionId: input.sessionId }), ...(input.projectId === undefined ? {} : { projectId: input.projectId }) },
    {
      platform: process.platform,
      sessionFolder: async (sessionId) => (await host.sessionWorkspace({ caller, sessionId })).path,
      projectFolder: async ({ sessionId }) => {
        const bound = sessionId === undefined ? null : (await host.getSessionProject({ caller, sessionId })).project;
        return bound?.rootPath ?? project?.rootPath ?? null;
      },
      sessionFolders: async (sessionId) => (sessionId === undefined ? [] : (await host.sessionReach(sessionId)).map((folder) => folder.path)),
      workspacesBase: ready.workspacesBase,
      ensureFolder,
    },
  );
  return ready.registry.create({
    ownerId: caller.id,
    shell,
    cwd: where.cwd,
    cwdSource: where.source,
    cols: input.cols,
    rows: input.rows,
    ...(input.title === undefined ? {} : { title: input.title }),
    ...(input.sessionId === undefined ? {} : { sessionId: input.sessionId }),
    ...(input.projectId === undefined ? {} : { projectId: input.projectId }),
    ...(input.idempotencyKey === undefined ? {} : { idempotencyKey: input.idempotencyKey }),
    ...(input.opener === undefined ? {} : { opener: input.opener }),
    ...(input.ownerSessionId === undefined ? {} : { ownerSessionId: input.ownerSessionId }),
    ...(input.agentEnv === undefined ? {} : { agentEnv: input.agentEnv }),
    ...(input.runtimeEnv === undefined ? {} : { runtimeEnv: input.runtimeEnv }),
  });
}

export function hostUpdateTerminal(host: Pick<IHost, "kernel">, state: TerminalsState | null, input: CallerInput & { readonly id: string; readonly shared?: boolean | undefined; readonly title?: string | undefined }): TerminalView {
  return admit(host, state, input.caller).registry.update(input.id, { shared: input.shared, title: input.title });
}

export function hostListTerminals(host: Pick<IHost, "kernel">, state: TerminalsState | null, input: CallerInput & { readonly sessionId?: string; readonly projectId?: string; readonly status?: TerminalStatus }): TerminalView[] {
  return admit(host, state, input.caller).registry.list({ ...(input.sessionId === undefined ? {} : { sessionId: input.sessionId }), ...(input.projectId === undefined ? {} : { projectId: input.projectId }), ...(input.status === undefined ? {} : { status: input.status }) });
}

export function hostGetTerminal(host: Pick<IHost, "kernel">, state: TerminalsState | null, input: CallerInput & { readonly id: string }): TerminalView {
  return admit(host, state, input.caller).registry.get(input.id);
}

export async function hostCloseTerminal(host: Pick<IHost, "kernel">, state: TerminalsState | null, input: CallerInput & { readonly id: string }): Promise<{ readonly closed: boolean }> {
  await admit(host, state, input.caller).registry.close(input.id);
  return { closed: true };
}

export function hostResizeTerminal(
  host: Pick<IHost, "kernel">,
  state: TerminalsState | null,
  input: CallerInput & { readonly id: string; readonly cols: number; readonly rows: number; readonly intent?: TerminalIntent },
): { readonly cols: number; readonly rows: number; readonly owner: boolean } {
  return admit(host, state, input.caller).registry.resize(input.id, input.caller.id, input.cols, input.rows, input.intent ?? TerminalIntent.Update);
}

export function hostTerminalInput(host: Pick<IHost, "kernel">, state: TerminalsState | null, input: CallerInput & { readonly id: string; readonly dataB64: string }): { readonly bytes: number } {
  const ready = admit(host, state, input.caller);
  return { bytes: ready.registry.input(input.id, new Uint8Array(Buffer.from(input.dataB64, "base64"))) };
}

export function hostAckTerminal(host: Pick<IHost, "kernel">, state: TerminalsState | null, input: CallerInput & { readonly id: string; readonly chars: number }): Record<string, never> {
  admit(host, state, input.caller).registry.ack(input.id, input.chars);
  return {};
}

export function hostAttachTerminal(
  host: Pick<IHost, "kernel">,
  state: TerminalsState | null,
  input: CallerInput & { readonly id: string; readonly after?: number; readonly restore?: TerminalRestore; readonly signal?: AbortSignal },
): AsyncGenerator<TerminalStreamItem, void, undefined> {
  const ready = admit(host, state, input.caller);
  // the terminal is looked up now, so an unknown id refuses the subscription before it starts
  ready.registry.get(input.id);
  return ready.registry.attach(input.id, { ...(input.after === undefined ? {} : { after: input.after }), ...(input.restore === undefined ? {} : { restore: input.restore }), ...(input.signal === undefined ? {} : { signal: input.signal }) });
}

export function hostWatchTerminals(
  host: Pick<IHost, "kernel">,
  state: TerminalsState | null,
  input: CallerInput & { readonly sessionId?: string; readonly after?: number; readonly signal?: AbortSignal },
): AsyncGenerator<TerminalChangeItem, void, undefined> {
  const ready = admit(host, state, input.caller);
  return ready.registry.watch({
    ...(input.after === undefined ? {} : { after: input.after }),
    ...(input.signal === undefined ? {} : { signal: input.signal }),
    ...(input.sessionId === undefined ? {} : { filter: (terminal: TerminalView) => terminal.sessionId === input.sessionId }),
  });
}

export function hostTerminalShells(host: Pick<IHost, "kernel">, state: TerminalsState | null, input: CallerInput): Promise<readonly DetectedShell[]> {
  return admit(host, state, input.caller).shells();
}


/** What a chat may do with a terminal. `visible`: it is the chat's own agent terminal, or a terminal of the user that is shared. `writable` is the same. */
export type TerminalAccess = { readonly visible: boolean; readonly writable: boolean };

export function terminalAccess(view: Pick<TerminalView, "opener" | "ownerSessionId" | "shared">, sessionId: string): TerminalAccess {
  const allowed = (view.opener === TerminalOpener.Agent && view.ownerSessionId === sessionId) || view.shared;
  return { visible: allowed, writable: allowed };
}

/**
 * The agent's terminals of one chat, for the `terminal_*` tools (`AgentTerminalPort`; docs/HOST.md, "Terminals"). The chat sees and acts on
 * its own agent-opened terminals and on the terminals of the user that are shared. What it may not see answers `terminal_not_found`, so
 * another chat's agent terminal does not exist for it. A terminal of the user that is not shared answers `terminal_not_shared` to a write
 * (the user told the agent its id) and `terminal_not_found` to a read.
 */
export function hostAgentTerminals(host: TerminalsHost, state: TerminalsState | null, who: { readonly caller: AiCaller; readonly sessionId: string }): AgentTerminalPort {
  const { caller, sessionId } = who;
  const registry = (): TerminalRegistry => admit(host, state, caller).registry;
  const known = (id: string, write: boolean): TerminalView => {
    const view = registry().get(id);
    const access = terminalAccess(view, sessionId);
    if (access.visible && (access.writable || !write)) {
      return view;
    }
    if (write && view.opener === TerminalOpener.User) {
      throw new TerminalError(AiErrorCode.TerminalNotShared, `terminal ${id} is the user's and is not shared with the agent: ask the user to share it`, { id });
    }
    throw new TerminalError(AiErrorCode.TerminalNotFound, `no terminal ${id}`, { id });
  };
  const asAgent = (view: TerminalView): AgentTerminalView => ({
    id: view.id,
    title: view.title,
    cwd: view.cwd,
    shell: view.shell,
    status: view.status,
    exitCode: view.exitCode,
    opener: view.opener,
    shared: view.shared,
    cols: view.cols,
    rows: view.rows,
  });
  return {
    async open(input) {
      const view = await hostCreateTerminal(host, state, {
        caller,
        sessionId,
        cols: input.cols ?? AGENT_TERMINAL_COLS,
        rows: input.rows ?? AGENT_TERMINAL_ROWS,
        ...(input.cwd === undefined ? {} : { cwd: input.cwd }),
        ...(input.shell === undefined ? {} : { shell: input.shell }),
        ...(input.title === undefined ? {} : { title: input.title }),
        opener: TerminalOpener.Agent,
        ownerSessionId: sessionId,
        agentEnv: true,
      });
      return asAgent(view);
    },
    list() {
      return registry()
        .list()
        .filter((view) => terminalAccess(view, sessionId).visible)
        .map(asAgent);
    },
    readLines(id, input = {}) {
      known(id, false);
      const read = registry().readLines(id, input.afterLine, input.maxLines);
      return read;
    },
    async readScreen(id) {
      known(id, false);
      return registry().readScreen(id);
    },
    send(id, input) {
      known(id, true);
      let bytes = 0;
      if (input.interrupt === true) {
        bytes += registry().interrupt(id);
      }
      const typed = `${input.text ?? ""}${input.enter === true ? "\r" : ""}`;
      if (typed !== "") {
        bytes += registry().input(id, new TextEncoder().encode(typed));
      }
      return { bytes };
    },
    wait(id, input) {
      known(id, false);
      return registry().waitFor(id, input);
    },
    run(id, input) {
      known(id, true);
      return registry().runCommand(id, { command: input.command, ...(input.timeoutMs === undefined ? {} : { timeoutMs: input.timeoutMs }), ...(input.signal === undefined ? {} : { signal: input.signal }) });
    },
    async close(id) {
      known(id, true);
      await registry().close(id);
      return { closed: true };
    },
  };
}

/** The size of a terminal the agent opens without one. */
export const AGENT_TERMINAL_COLS = 120;
export const AGENT_TERMINAL_ROWS = 30;
