import { spawn as nodeSpawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { appendFileSync, closeSync, cpSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { basename, isAbsolute, join, resolve } from "node:path";

import { UI_PLUGIN_MANIFEST_FILE, UI_PLUGIN_TOOLS } from "@agent-harness/protocol/wire";
import type { UiPluginPreviewResult } from "@agent-harness/protocol/wire";

import { UI_PLUGINS_DIR_ENV } from "./Store";

/*
 * Source preview, mode B of `ui_plugin_preview` (docs/specs/UI_PLUGINS_PLAN.md, 6.2, 6.3): the agent edited the app's source (or a manifest plugin) in a
 * worktree and wants to see it, without touching the running app or the person's data.
 *
 * Facts (the docs page of the tools subtask restates them):
 * - the tool asks a person every call (access `write`): it spawns processes. Input `{ target: "app", folder, workspace?, action?: "start" | "stop" }`.
 * - start: a free port by bind 0; the Vite dev server of `<workspace>/apps/agent-harness-app` with `AGENT_HARNESS_DEV_PORT=<port>`, process name
 *   `agent-harness-preview-<id>-vite`; a second engine (`apps/agent-harness-api/src/Sidecar.ts --port 0`), process name `agent-harness-preview-<id>-engine`, with
 *   `AGENT_HARNESS_DATA_DIR=<tmp>/agent-harness-preview-<id>/data` (never the real app data), a fresh launch token in `AGENT_HARNESS_LAUNCH_TOKEN`,
 *   `AGENT_HARNESS_PLUGINS` = a copy of `config/plugins.desktop.yaml` in the temp folder and `AGENT_HARNESS_UI_PLUGINS_DIR` = `<tmp>/.../ui-plugins` holding a copy
 *   of the plugin folder `folder`. The engine's real port is read from its log line `{"event":"listening",...}`.
 * - result: `http://localhost:<port>/?api=<engine url>&token=<token>` and the log paths. Browser mode loads NO modules: a module is previewed in the desktop app
 *   with `ui_plugin_install` status `preview`; this mode proves the app source, the manifest plugins and the data-dir isolation.
 * - every wait has a timeout; a step that hangs writes `STALE: <step>` into the logs and fails the start.
 * - cleanup is mandatory: on a failed start, a timeout, `action: "stop"` and process exit only the processes THIS run started are killed (Windows: `taskkill /T /F <pid>`,
 *   others the process group) and the temp folder is removed. A registry of running previews serves `stop`.
 */

export const PREVIEW_PREFIX = "agent-harness-preview-";
export const PREVIEW_STALE = "STALE: ";
export const LAUNCH_TOKEN_VARIABLE = "AGENT_HARNESS_LAUNCH_TOKEN";
const DEV_PORT_VARIABLE = "AGENT_HARNESS_DEV_PORT";
const DEFAULT_TIMEOUT_MS = 90_000;
const POLL_MS = 250;
const NOT_A_MODULE_NOTE =
  "Browser mode loads no UI modules: a module plugin is previewed in the desktop app with ui_plugin_install status preview. This preview shows the app source and manifest plugins on an isolated engine; the person merges the branch to ship app changes.";

export interface IProcessSpec {
  readonly name: string;
  readonly command: readonly string[];
  readonly cwd: string;
  readonly env: Readonly<Record<string, string>>;
  readonly logPath: string;
}
export interface IProcess {
  readonly name: string;
  readonly pid: number;
  /** Resolves with the exit code once the process is gone. */
  readonly exited: Promise<number>;
}
export interface IPreviewDeps {
  readonly spawn: (spec: IProcessSpec) => IProcess;
  readonly freePort: () => Promise<number>;
  readonly mkTempDir: (prefix: string) => string;
  readonly now: () => number;
  readonly kill: (process: IProcess) => void;
  readonly wait: (ms: number) => Promise<void>;
  /** Whether the dev server answers on this url. */
  readonly ready: (url: string) => Promise<boolean>;
  readonly readLog: (path: string) => string;
  readonly removeDir: (path: string) => void;
}
export interface IPreviewOptions {
  /** The worktree (or checkout) holding `apps/` and `config/`. */
  readonly workspace: string;
  /** The plugin folder (`.../<plugin_id>`, with a `ui.plugin.json`) to mount. */
  readonly folder: string;
  readonly timeoutMs?: number;
}
export interface IRunningPreview {
  readonly id: string;
  readonly result: UiPluginPreviewResult;
  readonly processes: readonly IProcess[];
  readonly tempDir: string;
}

const running = new Map<string, IRunningPreview>();
export const runningPreviews = (): readonly IRunningPreview[] => [...running.values()];

/** Kill what one preview started and remove its temp folder. */
export function stopPreview(preview: IRunningPreview, deps: Pick<IPreviewDeps, "kill" | "removeDir">): void {
  running.delete(preview.id);
  for (const one of preview.processes) {
    try {
      deps.kill(one);
    } catch {
      // already gone
    }
  }
  try {
    deps.removeDir(preview.tempDir);
  } catch {
    // a log still open on Windows: the temp folder is left for the system cleanup
  }
}

const stamp = (path: string, line: string): void => {
  try {
    appendFileSync(path, `${line}\n`);
  } catch {
    // the log may be gone with the folder
  }
};

/** Start a preview; every process it starts is killed again when a step fails. */
export async function startPreview(options: IPreviewOptions, deps: IPreviewDeps): Promise<IRunningPreview> {
  const timeout = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const id = randomBytes(4).toString("hex");
  const tempDir = deps.mkTempDir(`${PREVIEW_PREFIX}${id}-`);
  const logs = join(tempDir, "logs");
  mkdirSync(logs, { recursive: true });
  const viteLog = join(logs, "vite.log");
  const engineLog = join(logs, "engine.log");
  const started: IProcess[] = [];
  const fail = (step: string, message: string): Error => {
    for (const log of [viteLog, engineLog]) {
      stamp(log, `${PREVIEW_STALE}${step}`);
    }
    return new Error(`${message} (${PREVIEW_STALE}${step}; logs ${viteLog}, ${engineLog})`);
  };
  const waitFor = async <T>(step: string, check: () => Promise<T | null> | T | null, alive: IProcess): Promise<T> => {
    const deadline = deps.now() + timeout;
    let gone = false;
    void alive.exited.then(() => (gone = true));
    for (;;) {
      const value = await check();
      if (value !== null) {
        return value;
      }
      if (gone) {
        throw fail(step, `${alive.name} stopped while waiting for ${step}`);
      }
      if (deps.now() >= deadline) {
        throw fail(step, `${step} did not happen within ${Math.round(timeout / 1000)} s`);
      }
      await deps.wait(POLL_MS);
    }
  };
  try {
    const workspace = resolve(options.workspace);
    const pluginId = basename(resolve(options.folder));
    if (!existsSync(join(options.folder, UI_PLUGIN_MANIFEST_FILE))) {
      throw new Error(`${options.folder} has no ${UI_PLUGIN_MANIFEST_FILE}: \`folder\` is the plugin folder`);
    }
    const dataDir = join(tempDir, "data");
    const pluginsDir = join(tempDir, "ui-plugins");
    mkdirSync(dataDir, { recursive: true });
    cpSync(options.folder, join(pluginsDir, pluginId), { recursive: true });
    const base = join(workspace, "config", "plugins.desktop.yaml");
    const pluginsFile = join(tempDir, "plugins.yaml");
    writeFileSync(pluginsFile, readFileSync(base, "utf8"));
    const token = `agha_launch_${randomBytes(24).toString("hex")}`;
    const port = await deps.freePort();

    const vite = deps.spawn({
      name: `${PREVIEW_PREFIX}${id}-vite`,
      command: ["bun", "run", "dev"],
      cwd: join(workspace, "apps", "agent-harness-app"),
      env: { [DEV_PORT_VARIABLE]: String(port) },
      logPath: viteLog,
    });
    started.push(vite);
    const engine = deps.spawn({
      name: `${PREVIEW_PREFIX}${id}-engine`,
      command: ["bun", "run", join(workspace, "apps", "agent-harness-api", "src", "Sidecar.ts"), "--port", "0"],
      cwd: dataDir,
      env: {
        AGENT_HARNESS_DATA_DIR: dataDir,
        AGENT_HARNESS_PLUGINS: pluginsFile,
        [UI_PLUGINS_DIR_ENV]: pluginsDir,
        [LAUNCH_TOKEN_VARIABLE]: token,
      },
      logPath: engineLog,
    });
    started.push(engine);

    const apiUrl = await waitFor(
      "engine listening",
      () => {
        const match = /"event"\s*:\s*"listening"[^\n]*?"url"\s*:\s*"([^"]+)"/.exec(deps.readLog(engineLog));
        return match === null ? null : (match[1] as string);
      },
      engine,
    );
    const url = `http://localhost:${port}/`;
    await waitFor("vite dev server", async () => ((await deps.ready(url)) ? true : null), vite);

    const result: UiPluginPreviewResult = {
      url: `${url}?api=${encodeURIComponent(apiUrl)}&token=${encodeURIComponent(token)}`,
      api_url: apiUrl,
      port,
      log_paths: [viteLog, engineLog],
      processes: started.map((one) => one.name),
      next_step: `Open the url in a browser. ${NOT_A_MODULE_NOTE} Stop it with ${UI_PLUGIN_TOOLS.preview} action "stop".`,
    };
    const preview: IRunningPreview = { id, result, processes: started, tempDir };
    running.set(id, preview);
    return preview;
  } catch (error) {
    stopPreview({ id, result: undefined as never, processes: started, tempDir }, deps);
    throw error;
  }
}

// ── the real dependencies ───────────────────────────────────────────────────────────────────────────────────────────

const killTree = (one: IProcess): void => {
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/T", "/F", "/PID", String(one.pid)], { windowsHide: true, stdio: "ignore" });
  } else {
    try {
      process.kill(-one.pid, "SIGKILL");
    } catch {
      // not a group leader or gone
    }
  }
};

export const realDeps: IPreviewDeps = {
  spawn: (spec) => {
    const out = openSync(spec.logPath, "a");
    const child = nodeSpawn(spec.command[0] as string, spec.command.slice(1), {
      cwd: spec.cwd,
      env: { ...process.env, ...spec.env },
      stdio: ["ignore", out, out],
      windowsHide: true,
      detached: process.platform !== "win32",
      shell: process.platform === "win32",
    });
    closeSync(out);
    const exited = new Promise<number>((done) => {
      child.once("exit", (code) => done(code ?? 1));
      child.once("error", () => done(1));
    });
    return { name: spec.name, pid: child.pid ?? 0, exited };
  },
  freePort: () =>
    new Promise((done, reject) => {
      const server = createServer();
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => {
        const address = server.address();
        const port = typeof address === "object" && address !== null ? address.port : 0;
        server.close(() => done(port));
      });
    }),
  mkTempDir: (prefix) => mkdtempSync(join(tmpdir(), prefix)),
  now: () => Date.now(),
  kill: killTree,
  wait: (ms) => new Promise((done) => setTimeout(done, ms)),
  ready: async (url) => {
    try {
      return (await fetch(url, { signal: AbortSignal.timeout(2000) })).ok;
    } catch {
      return false;
    }
  },
  readLog: (path) => {
    try {
      return readFileSync(path, "utf8");
    } catch {
      return "";
    }
  },
  removeDir: (path) => rmSync(path, { recursive: true, force: true }),
};

let hooked = false;
const hookExit = (): void => {
  if (hooked) {
    return;
  }
  hooked = true;
  process.on("exit", () => {
    for (const preview of runningPreviews()) {
      stopPreview(preview, realDeps);
    }
  });
};

// ── the tool ────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface IPreviewToolContext {
  readonly tools: { register: (name: string, spec: Record<string, unknown>) => unknown };
}
export interface IRegisterPreviewOptions {
  /** The worktree used when the input names no `workspace` (default: the current folder). */
  readonly workspace?: string;
  readonly deps?: IPreviewDeps;
}

const text = (input: Readonly<Record<string, unknown>>, key: string): string => (typeof input[key] === "string" ? (input[key] as string).trim() : "");

/** Register `ui_plugin_preview`. It spawns processes, so its access is `write` (a person approves every call, and the install gate does not apply to it). */
export function registerPreviewTool(ctx: IPreviewToolContext, options: IRegisterPreviewOptions = {}): void {
  const deps = options.deps ?? realDeps;
  ctx.tools.register(UI_PLUGIN_TOOLS.preview, {
    description:
      "Preview app source or a manifest plugin in a browser: starts the Vite dev server of a worktree and a second, isolated engine (own temp data folder, own token) that mounts " +
      "`folder`, and returns the url. Browser mode loads no UI modules: preview a module plugin in the desktop app with ui_plugin_install status preview. " +
      'Every wait has a timeout and what it started is killed on failure; `action: "stop"` kills it. A person approves every call.',
    access: "write",
    inputSchema: {
      type: "object",
      properties: {
        target: { type: "string", enum: ["app"], description: "`app`: the app source in a worktree." },
        folder: { type: "string", description: "Absolute path of the plugin folder (with ui.plugin.json) to mount. Not needed for `stop`." },
        workspace: { type: "string", description: "Absolute path of the worktree with apps/ and config/ (default: the current folder)." },
        action: { type: "string", enum: ["start", "stop"], description: "`start` (default) or `stop` every preview this engine started." },
      },
      required: ["target"],
    },
    handler: async (input: Readonly<Record<string, unknown>>) => {
      if (text(input, "target") !== "app") {
        throw new Error('target is "app"');
      }
      if (text(input, "action") === "stop") {
        const all = runningPreviews();
        for (const one of all) {
          stopPreview(one, deps);
        }
        return `Stopped ${all.length} preview(s): ${all.flatMap((one) => one.result.processes).join(", ") || "none was running"}.`;
      }
      const folder = text(input, "folder");
      if (!isAbsolute(folder)) {
        throw new Error("`folder` is the absolute path of the plugin folder");
      }
      const given = text(input, "workspace");
      hookExit();
      const preview = await startPreview({ workspace: given === "" ? (options.workspace ?? process.cwd()) : given, folder }, deps);
      return JSON.stringify(preview.result, null, 2);
    },
  });
}
