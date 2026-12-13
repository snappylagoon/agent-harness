import { Command } from "@tauri-apps/plugin-shell";

import type { SpawnSpec, SpawnedProcess, Spawner } from "./Manager";

// The one place that touches the Tauri shell plugin. Not exercised by the tests (it needs a Tauri runtime); its types are checked
// against the plugin's own declarations by `bun run typecheck`.

/** The name `bundle.externalBin` and the capability give the sidecar (src-tauri/tauri.conf.json, src-tauri/capabilities/default.json). */
export const SIDECAR_PROGRAM = "binaries/agent-harness-api";

/** Remembers what was emitted before the first listener attached, so a line printed during `spawn()` is not lost. */
function channel<T extends unknown[]>(): { emit: (...args: T) => void; listen: (listener: (...args: T) => void) => void } {
  const history: T[] = [];
  const listeners: ((...args: T) => void)[] = [];
  return {
    emit: (...args) => {
      history.push(args);
      listeners.forEach((listener) => listener(...args));
    },
    listen: (listener) => {
      listeners.push(listener);
      history.forEach((args) => listener(...args));
    },
  };
}

export class TauriSpawner implements Spawner {
  /** `cwd` is the app data folder: the relative libSQL path of the plugins file lands there. */
  constructor(private readonly cwd: string) {}

  async spawn(spec: SpawnSpec): Promise<SpawnedProcess> {
    // processGroup: the kill reaches the child's own children (a job object on Windows). The token is in `env`, never in the arguments.
    const options = { env: { ...spec.env }, cwd: this.cwd, processGroup: true };
    // A versioned binary (`spec.program`, an absolute path under the app data folder) runs as a plain shell command; the shipped sidecar as the bundled one.
    // unverified: not run here. The non-default path needs a shell scope entry for the versioned folder in capabilities/default.json (a protected file; pending approval, docs/SELF_EDIT.md).
    const command = spec.program === undefined ? Command.sidecar(SIDECAR_PROGRAM, [], options) : Command.create(spec.program, [], options);
    const lines = channel<["stdout" | "stderr", string]>();
    const exits = channel<[{ code: number | null; signal: number | null }]>();
    const errors = channel<[string]>();
    command.stdout.on("data", (line) => lines.emit("stdout", line));
    command.stderr.on("data", (line) => lines.emit("stderr", line));
    command.on("close", ({ code, signal }) => exits.emit({ code, signal }));
    command.on("error", (message) => errors.emit(message));
    const child = await command.spawn();
    return {
      onLine: lines.listen,
      onExit: exits.listen,
      onError: errors.listen,
      kill: () => child.kill(),
    };
  }
}
