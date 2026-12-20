import { appendFileSync, existsSync, mkdirSync, renameSync, rmSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

import { WORKSPACES_ENV } from "@agent-harness/agent";
import { PROJECTS_ENV } from "@agent-harness/core";
import { HostLogKind, HostLogLevel, configureHostLog, flushHostLog, hostLog } from "@agent-harness/core/HostLog";
import { ENGINE_DIR_ENV, PLUGIN_OVERRIDES_ENV, createHost, createLocalSpeech } from "@agent-harness/host";
import { COMMANDS_DIR_ENV } from "@agent-harness/plugin-commands";
import { PROMPTS_DIR_ENV } from "@agent-harness/plugin-prompts";
import type { HostExtractorsRow, HostOptions, IHost } from "@agent-harness/host";

import { ALLOW_DOWNGRADE_ENV, PreflightNotToleratedError, preflight, readDeploymentWitness, refuseSchemaTooNew, storageUrlOf } from "./Preflight";
import { startApiServer } from "./Server";
import { SERVER_VERSION } from "./Version";
import { RequestTracker } from "./Requests";
import { installCrashHandlers, startVitals } from "./Vitals";
import type { ApiServer } from "./Server";
import { DEPLOYMENT_BOOTSTRAP_ENV, DEPLOYMENT_GENERATION_ENV, DEPLOYMENT_RECEIPT_ENV, DeploymentAdmission, DeploymentPurpose } from "./DeploymentAdmission";
import { createDeploymentControl, installDeploymentControl } from "./DeploymentControl";
import { createBrowserControllerBridge } from "./native/BrowserController";
import { BROWSER_BOOTSTRAP_ENV, NATIVE_OWNER_REF_ENV, createBrowserNativeAssertion, privateBrowserLifecycle } from "./native/BrowserCustody";
import { BrowserControllerBootstrapWireSchema } from "@agent-harness/protocol/BrowserAutomation";
import { fromWire } from "@agent-harness/protocol";
import type { BrowserControllerBootstrap } from "@agent-harness/protocol/BrowserAutomation";

// the API program and `agha serve`: build a host from a plugins file and the environment, serve it, print where it listens.

export const LAUNCH_TOKEN_ENV = "AGENT_HARNESS_LAUNCH_TOKEN";

const USAGE = `the API server (REST and WebSocket) in front of one host

  --plugins <file>        plugins file (or AGENT_HARNESS_PLUGINS)
  --data <dir>            the data folder of a program that has its own plugin rows (or AGENT_HARNESS_DATA_DIR)
  --files <dir>           local file store for attachments (or AGENT_HARNESS_FILES_DIR)
  --trace <dir>           local trace store: the full event log of each turn (or AGENT_HARNESS_TRACE_DIR)
  --workspace-folders <file>  the file that lists the folders given to the file tools besides each session's own (or AGENT_HARNESS_WORKSPACE_FOLDERS; default <data>/workspace-folders.json)
  --workspaces <dir>      the base folder of the sessions' working folders, <dir>/<session id>, where the file tools read and write (or AGENT_HARNESS_WORKSPACES_DIR)
  --projects <dir>        the projects base: each project has its folder <dir>/<slug> (or AGENT_HARNESS_PROJECTS_DIR; default ./projects)
  --system-prompt <file>  the system prompt the program ships, markdown, read at the start of every turn (or AGENT_HARNESS_SYSTEM_PROMPT; docs/SYSTEM_PROMPT.md)
  --system-prompt-dir <dir>  the person's folder: its system_prompt.md replaces that file and its system_prompt.append.md is added after (or AGENT_HARNESS_SYSTEM_PROMPT_DIR)
  --commands <dir>        the user's command files, markdown, one per command (or AGENT_HARNESS_COMMANDS_DIR); a missing folder is no error
  --prompts <dir>         the user's operation prompts, one op_<operation>.md per overridden prompt (or AGENT_HARNESS_PROMPTS_DIR); made when missing; what prompts.* edit
  --agent-model <model>   the host's agent model (or AGENT_HARNESS_AGENT_MODEL)
  --tenant <name>         the host's tenant, default "default" (or AGENT_HARNESS_TENANT)
  --web-dir <dir>         the versioned web bundles of the app, served under /app-bundle/ (or AGENT_HARNESS_WEB_DIR; default <data>/web when --data is set)
  --host <address>        listen address, default 127.0.0.1
  --port <n>              listen port, default 0 (a free one)
  --cors-origin <origin>  an origin a browser page may call from (repeatable); none by default
  --log-file <path>       append everything written to standard output and standard error to this file, one line per write, folders made, rotated once at 5 MB (or AGENT_HARNESS_LOG_FILE; default <data>/logs/sidecar.log); a failed write never stops the server
  --check                 preflight: run the startup schema migration on a COPY of the database, print one JSON line {"event":"preflight","database","stored_version","build_version","added_tables","added_columns","dropped_columns","downgrade_refused","old_build_tolerates","reasons"} and exit (0 when the previous build tolerates it, 3 when not); the database itself is not written
  --allow-downgrade       open a database whose schema version is newer than this build's (or AGENT_HARNESS_ALLOW_DOWNGRADE=1); without it that is refused
  --exit-on-stdin-close   stop when standard input closes (a parent process stopping its child; Windows has no SIGTERM)

Authentication: the per-launch token is read from ${LAUNCH_TOKEN_ENV} (agha_launch_<secret>). Other tokens
come from the auth row of the plugins file (docs/AUTH.md). It prints one line on standard output when it listens:
  {"event":"listening","port":N,"url":"http://127.0.0.1:N"}
Stop it with POST /api/v1/harness/shutdown (a token with the admin:operator scope) or by closing its standard input.`;

type Parsed = { readonly values: Map<string, string[]>; readonly flags: Set<string> };

function parse(argv: readonly string[]): Parsed {
  const values = new Map<string, string[]>();
  const flags = new Set<string>();
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]!;
    if (arg === "--exit-on-stdin-close" || arg === "--help" || arg === "--check" || arg === "--allow-downgrade" || arg === "--no-env-file") {
      flags.add(arg.slice(2));
    } else if (arg.startsWith("--") && index + 1 < argv.length) {
      const name = arg.slice(2);
      values.set(name, [...(values.get(name) ?? []), argv[(index += 1)]!]);
    } else {
      throw new Error(`unknown argument ${arg}\n\n${USAGE}`);
    }
  }
  return { values, flags };
}

/** The size at which the tee file rotates to `<file>.1` (one older file is kept). */
export const TEE_MAX_BYTES = 5 * 1024 * 1024;

/** Tee standard output (`out`, console.log) and standard error (console.error, process.stderr.write) into a file, synchronously so lines survive a closed stdout. A failed write is ignored. */
function teeToFile(path: string, out: (line: string) => void, maxBytes = TEE_MAX_BYTES): { readonly out: (line: string) => void; readonly restore: () => void } {
  let ready = false;
  let inside = false;
  let size = 0;
  const append = (text: string): void => {
    try {
      if (!ready) {
        mkdirSync(dirname(path), { recursive: true });
        size = existsSync(path) ? statSync(path).size : 0;
        ready = true;
      }
      const line = text.endsWith("\n") ? text : `${text}\n`;
      if (size > 0 && size + line.length > maxBytes) {
        rmSync(`${path}.1`, { force: true });
        renameSync(path, `${path}.1`);
        size = 0;
      }
      appendFileSync(path, line);
      size += line.length;
    } catch {
      // the log is a convenience: the server goes on without it
    }
  };
  // console.* may call process.stderr.write inside: `inside` keeps one write from being logged twice
  const guarded = (original: (...args: unknown[]) => unknown): ((...args: unknown[]) => unknown) => (...args: unknown[]) => {
    if (inside) {
      return original(...args);
    }
    inside = true;
    append(args.map((arg) => (typeof arg === "string" ? arg : Bun.inspect(arg))).join(" "));
    try {
      return original(...args);
    } finally {
      inside = false;
    }
  };
  const log = console.log;
  const error = console.error;
  const write = process.stderr.write;
  console.log = guarded(log.bind(console)) as typeof console.log;
  console.error = guarded(error.bind(console)) as typeof console.error;
  process.stderr.write = ((chunk: string | Uint8Array, ...rest: unknown[]) => {
    if (!inside) {
      append(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"));
    }
    return (write as (...args: unknown[]) => boolean).call(process.stderr, chunk, ...rest);
  }) as typeof process.stderr.write;
  return {
    out: (line) => {
      append(line);
      try {
        out(line);
      } catch {
        // a closed standard output (EPIPE) must not stop a server that has a log
      }
    },
    restore: () => {
      console.log = log;
      console.error = error;
      process.stderr.write = write;
    },
  };
}

/** What a compiled program adds (`Modules.ts`, docs/COMPILED_BUILD.md): the module map, the extractors, and plugin rows to use when no file is named. */
export type ServeExtras = {
  readonly modules?: Readonly<Record<string, object>>;
  readonly extractors?: HostExtractorsRow;
  /** The agent model when the program's own rows are used and none is named. */
  readonly defaultAgentModel?: string;
  readonly sessionHookScripts?: string;
  readonly defaultPlugins?: (dataDir: string | undefined) => HostOptions["plugins"];
};

export type ServeResult = { readonly server: ApiServer; readonly host: IHost } | null;

/** Run the server as the binary does; null after `--help` or a `--check` the previous build tolerates (a `PreflightNotToleratedError` otherwise). Resolves once it listens. */
export async function serve(argv: readonly string[], env: Record<string, string | undefined> = process.env, plainOut: (line: string) => void = (line) => console.log(line), extras: ServeExtras = {}): Promise<ServeResult> {
  const { values, flags } = parse(argv);
  if (flags.has("help")) {
    plainOut(USAGE);
    return null;
  }
  const one = (name: string, variable: string): string | undefined => values.get(name)?.[0] ?? (env[variable] === "" ? undefined : env[variable]);
  const dataDir = one("data", "AGENT_HARNESS_DATA_DIR");
  const named = one("plugins", "AGENT_HARNESS_PLUGINS");
  const plugins = named ?? extras.defaultPlugins?.(dataDir);
  if (plugins === undefined) {
    throw new Error(`a plugins file is required: --plugins <file>\n\n${USAGE}`);
  }
  const allowDowngrade = flags.has("allow-downgrade") || env[ALLOW_DOWNGRADE_ENV] === "1";
  if (flags.has("check")) {
    const snapshot = values.get("check-database")?.[0];
    const report = await preflight(snapshot === undefined ? storageUrlOf(plugins) : `sqlite:${resolve(snapshot)}`, allowDowngrade);
    plainOut(JSON.stringify(report));
    if (!report.old_build_tolerates) {
      throw new PreflightNotToleratedError(report);
    }
    return null;
  }
  // the host log: always on, in the data folder, before anything else can fail
  const logsDir = resolve(dataDir ?? "data", "logs");
  configureHostLog({ dir: logsDir });
  const removeCrashHandlers = installCrashHandlers();
  if (!allowDowngrade) {
    await refuseSchemaTooNew(storageUrlOf(plugins));
  }
  if (allowDowngrade) {
    // the storage plugin reads it when it opens the database
    process.env[ALLOW_DOWNGRADE_ENV] = "1";
  }
  const tenant = one("tenant", "AGENT_HARNESS_TENANT");
  // a program with its own rows keeps attachments and traces beside its database
  const files = one("files", "AGENT_HARNESS_FILES_DIR") ?? (named === undefined && plugins !== undefined ? resolve(dataDir ?? "data", "files") : undefined);
  const trace = one("trace", "AGENT_HARNESS_TRACE_DIR") ?? (named === undefined ? resolve(dataDir ?? "data", "traces") : undefined);
  const workspaces = one("workspaces", WORKSPACES_ENV);
  const projects = one("projects", PROJECTS_ENV);
  // the folders a person gave the file tools: one small file beside the data (made when the first one is added)
  const workspaceFolders = resolve(one("workspace-folders", "AGENT_HARNESS_WORKSPACE_FOLDERS") ?? join(dataDir ?? "data", "workspace-folders.json"));
  const hookScripts = extras.sessionHookScripts ?? env["AGENT_HARNESS_SESSION_HOOK_SCRIPTS"];
  const commands = one("commands", COMMANDS_DIR_ENV);
  const prompts = one("prompts", PROMPTS_DIR_ENV);
  const promptFile = one("system-prompt", "AGENT_HARNESS_SYSTEM_PROMPT");
  const promptDir = one("system-prompt-dir", "AGENT_HARNESS_SYSTEM_PROMPT_DIR");
  const model = one("agent-model", "AGENT_HARNESS_AGENT_MODEL") ?? (named === undefined ? extras.defaultAgentModel : undefined);
  const launch = (env[LAUNCH_TOKEN_ENV] ?? "") !== "";
  // a handover (docs/SELF_EDIT.md): the worker name of the process this one replaces, so its jobs become lost at start
  const previousWorker = (env["AGENT_HARNESS_PREVIOUS_WORKER"] ?? "") === "" ? undefined : env["AGENT_HARNESS_PREVIOUS_WORKER"];
  // the local speech engine (bundled; its folder comes from the environment) and the local model on `<data>/speech`, downloaded only with consent; the engine goes to the host as `localTranscriber`, the model manager and the consent list in its `speech` option
  const speech = createLocalSpeech({ dataDir: resolve(dataDir ?? "data"), ...(env[ENGINE_DIR_ENV] === undefined || env[ENGINE_DIR_ENV] === "" ? {} : { engineDir: env[ENGINE_DIR_ENV] }) });
  const options: HostOptions = {
    ...(hookScripts ? { sessionHookScripts: resolve(hookScripts) } : {}),
    localTranscriber: speech.transcriber,
    speech: { models: speech.models, engine: speech.transcriber, dataDir: resolve(dataDir ?? "data") },
    plugins,
    // the person's switches of the shipped plugin rows (Settings > Extensions) live beside the data, unless the environment names another file
    ...(env[PLUGIN_OVERRIDES_ENV] === undefined || env[PLUGIN_OVERRIDES_ENV] === "" ? (dataDir === undefined ? {} : { pluginOverrides: resolve(dataDir, "plugin-overrides.json") }) : {}),
    ...(previousWorker === undefined ? {} : { previousWorker }),
    ...(tenant === undefined ? {} : { tenant }),
    ...(files === undefined ? {} : { files: { kind: "local", directory: files } }),
    ...(trace === undefined ? {} : { trace: { directory: trace } }),
    ...(workspaces === undefined ? {} : { workspaces: resolve(workspaces) }),
    workspaceFolders,
    // where `bash` keeps the whole output of a cut command, beside the data
    ...(dataDir === undefined ? {} : { toolOutputDir: resolve(dataDir, "tool-output") }),
    // the hidden per-turn snapshots of the working folders (the Changes feed and undo), beside the data, never inside a working folder
    ...(dataDir === undefined ? {} : { snapshotsDir: resolve(dataDir, "snapshots") }),
    ...(projects === undefined ? {} : { projects: resolve(projects) }),
    ...(commands === undefined ? {} : { commands: resolve(commands) }),
    ...(prompts === undefined ? {} : { promptsDir: resolve(prompts) }),
    ...(promptFile === undefined && promptDir === undefined ? {} : { systemPrompt: { ...(promptFile === undefined ? {} : { file: resolve(promptFile) }), ...(promptDir === undefined ? {} : { dir: resolve(promptDir) }) } }),
    ...(model === undefined ? {} : { agent: { model } }),
    following: true,
    // a turn the engine starts (the result of a background delegate, delivered to its chat) is `pending` until something runs it: the server has no caller waiting on it
    loops: { turns: {} },
    ...(extras.modules === undefined ? {} : { modules: extras.modules }),
    ...(extras.extractors === undefined ? {} : { extractors: extras.extractors }),
    ...(launch ? { auth: { launch: { tokenEnv: LAUNCH_TOKEN_ENV, tenant: tenant ?? "default" } } } : {}),
  };
  // a terminal is a shell: only the desktop sidecar (started with the launch token, on loopback) runs them, unless AGENT_HARNESS_TERMINALS says otherwise
  const terminalsFlag = env["AGENT_HARNESS_TERMINALS"];
  const terminals = terminalsFlag === undefined || terminalsFlag === "" ? launch : terminalsFlag === "1";
  const nativeStartup = (stage: "host_pending"|"host_ready"|"assertion_pending"|"assertion_ready"|"browser_ready"|"listen_pending") => { if (env[NATIVE_OWNER_REF_ENV]) process.stderr.write(`managed_startup_stage:${stage}\n`); };
  nativeStartup("host_pending");
  const host = await createHost({ ...options, ...(terminals ? { terminals: { enabled: true } } : {}) });
  nativeStartup("host_ready");

  const webDir = one("web-dir", "AGENT_HARNESS_WEB_DIR") ?? (dataDir === undefined ? undefined : join(dataDir, "web"));
  const port = one("port", "AGENT_HARNESS_PORT");
  const fromEnv = (env["AGENT_HARNESS_CORS_ORIGINS"] ?? "").split(",").map((origin) => origin.trim()).filter((origin) => origin !== "");
  const origins = values.get("cors-origin") ?? (fromEnv.length > 0 ? fromEnv : undefined);
  const deploymentAdmission = env[DEPLOYMENT_RECEIPT_ENV] ? new DeploymentAdmission(env[DEPLOYMENT_RECEIPT_ENV], Number(env[DEPLOYMENT_GENERATION_ENV]), env[DEPLOYMENT_BOOTSTRAP_ENV] === "1" ? DeploymentPurpose.Bootstrap : DeploymentPurpose.Job) : undefined;
  let browser: ReturnType<typeof privateBrowserLifecycle> | undefined;
  let browserBridge: ReturnType<typeof createBrowserControllerBridge> | undefined;
  if (deploymentAdmission && env[NATIVE_OWNER_REF_ENV]) {
    nativeStartup("assertion_pending");
    const native = await createBrowserNativeAssertion(env[NATIVE_OWNER_REF_ENV]!);
    nativeStartup("assertion_ready");
    browserBridge = createBrowserControllerBridge({ relay: host.browserAutomationRelay, onControllerChanged: host.browserAutomationRelay.bindController,onInputsClosed:async()=>{await host.browserAutomationRelay.closeInputs();await host.browserAutomationRelay.waitForCleanup(AbortSignal.timeout(30000));},assertCleanupLive:async(reference)=>browser?browser.assertCleanupLive(reference):{active:false,...reference}, assertLive: async (reference) => {
      if (!browser || deploymentAdmission.phase !== "open") return { active: false, ...reference };
      return await browser.assertLive(reference);
    } });
    browser = privateBrowserLifecycle(browserBridge, native);
    if (env[BROWSER_BOOTSTRAP_ENV]) {
      try { await browser.install(fromWire(BrowserControllerBootstrapWireSchema, BrowserControllerBootstrapWireSchema.parse(JSON.parse(env[BROWSER_BOOTSTRAP_ENV]!))) as BrowserControllerBootstrap, AbortSignal.timeout(5000)); }
      catch { await host.dispose(); throw new Error("browser_native_owner_unavailable"); }
    }
  }
  nativeStartup("browser_ready");
  nativeStartup("listen_pending");
  const requests = new RequestTracker();
  const server = await startApiServer({
    host,
    requests,
    ...(deploymentAdmission ? { deploymentAdmission } : {}),
    ...(browserBridge&&browser ? { browserController: {...browserBridge,closeInputs:browser.closeInputs,prepareStop:browser.prepareStop} } : {}),
    ...(one("host", "AGENT_HARNESS_HOST") === undefined ? {} : { hostname: one("host", "AGENT_HARNESS_HOST")! }),
    ...(port === undefined ? {} : { port: Number(port) }),
    ...(webDir === undefined ? {} : { webBundleDir: resolve(webDir) }),
    ...(origins === undefined ? {} : { corsOrigins: origins }),
  });
  const tee = teeToFile(resolve(one("log-file", "AGENT_HARNESS_LOG_FILE") ?? join(logsDir, "sidecar.log")), plainOut);
  const out = tee.out;
  if (deploymentAdmission) {
    const remove = installDeploymentControl(createDeploymentControl(host, server, deploymentAdmission, () => readDeploymentWitness(storageUrlOf(plugins)), browser), out);
    void server.closed.then(remove);
  }
  hostLog(HostLogLevel.Info, HostLogKind.HostStart, { version: SERVER_VERSION, dataDir: resolve(dataDir ?? "data"), port: server.port });
  // the log lives as long as the server: a stop (the method, or the shutdown route) logs host_stop and gives the console back
  let ended = false;
  const end = (): void => {
    if (!ended) {
      ended = true;
      hostLog(HostLogLevel.Info, HostLogKind.HostStop, { version: SERVER_VERSION, pid: process.pid });
      stopVitals();
      removeCrashHandlers();
      flushHostLog();
      tee.restore();
    }
  };
  const stopVitals = startVitals({ requests });
  void server.closed.then(end);
  const stop = server.stop.bind(server);
  (server as { stop: () => Promise<void> }).stop = async () => {
    await stop();
    end();
  };
  if (host.describe().auth === "none") {
    console.error(`api: the host has no auth seam: every request except /healthz is refused (set ${LAUNCH_TOKEN_ENV} or add an auth row to the plugins file)`);
  }
  if (flags.has("exit-on-stdin-close") || env["AGENT_HARNESS_EXIT_ON_STDIN_CLOSE"] === "1") {
    // the parent closing our standard input is the portable "stop": a hard kill runs no handler on Windows
    process.stdin.on("end", () => void server.stop());
    process.stdin.on("close", () => void server.stop());
    process.stdin.resume();
  }
  out(JSON.stringify({ event: "listening", port: server.port, url: server.url }));
  return { server, host };
}
