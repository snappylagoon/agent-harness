import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { z } from "zod";

import { HARNESS_NAME, newShortId, shown } from "@agent-harness/core";
import { AiToolAccess, AiToolErrorKind } from "./Contract";
import { BuiltinTool } from "./BuiltinNames";
import { workdirOfAsync } from "./Bash";
import type { TaskCheckout } from "./Bash";
import { resolveReal } from "./FilePaths";
import type { Workspace } from "./FilePaths";
import { AiToolFailure } from "./Local";
import type { AiToolContext, AiToolOptions, LocalRuntime } from "./Local";
import { LOG_DEFAULT_TAIL, LOG_MAX_LINES, LogLevel, readLogText, tailLines } from "./LogRead";
import { PROCESS_NAME_PREFIX } from "./Processes";
import type { ProcessRegistry } from "./Processes";
import { registerCandidateView } from "./CandidateView";
import type { CandidateViewOptions, ViewTarget } from "./CandidateView";
import type { ShellSpec } from "./Shell";
import { toolCallContext } from "./Workspaces";
import type { ToolCallContext } from "./Workspaces";

/**
 * A candidate: a second copy of this program, built from a task checkout, that the session starts, looks at, calls and stops.
 *
 *     candidate_start(worktree?, workdir?)                          -> {id, pid, url, port, logFile, dataDir, buildId, worktree}
 *     candidate_stop(id, grace_seconds?)                            -> {id, stopped, exited, killed, exitCode}
 *     candidate_status(id)                                          -> process state, url, build id, health now, the last log lines
 *     candidate_logs(id, tail?, level?, since?, until?, offset?, limit?)  -> what `log_read` answers for the candidate's log
 *     candidate_call(id, method, params?)                           -> {status, body} of one authenticated request to the candidate
 *     candidate_view(id, app_url?, path?, mode, ...)                -> screenshot, DOM or console of a page (see CandidateView.ts)
 *
 * A candidate never touches the running install: it has a data folder of its own under the temp folder (never the app data folder, never `./data`),
 * a free port on 127.0.0.1, a launch token and a master key made for it, and its own database. The token and the key live in the process
 * environment and in the handle; no tool answer, log line or error shows them. It is a process of `ProcessRegistry` (so the session's limit,
 * `log_read` and the end of the session apply) and belongs to the session that started it: another session gets `not_found`.
 *
 * `candidate_start` waits for the `listening` line in the log, then for `GET /healthz`, then checks that the `build_id` the candidate reports
 * (a `-dirty` suffix is ignored: a task checkout has changes in it) is the commit of the worktree; otherwise it stops the candidate and fails
 * `build_id_mismatch`. `candidate_call` sends to the URL of the handle only, never to one the model names; its method names are the catalogue's
 * (`sessions.create`), mapped to a verb and a route through the candidate's own `packages/protocol/generated/openapi.json`.
 */

const LISTEN_TIMEOUT_MS = 60_000;
const HEALTH_TIMEOUT_MS = 60_000;
const CALL_TIMEOUT_MS = 30_000;
const POLL_MS = 100;
const DEFAULT_GRACE_SECONDS = 10;
const MAX_GRACE_SECONDS = 60;
const STATUS_LINES = 20;
const FAILURE_LINES = 30;
const BODY_CHARS = 20_000;
const SIDECAR = `apps/${HARNESS_NAME}-api/src/Sidecar.ts`;
const ROUTE_TABLE = "packages/protocol/generated/openapi.json";
const TOKEN_ALPHABET = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";
const SHUTDOWN_METHOD = /shutdown/i;
const PATH_PARAM = /\{([A-Za-z0-9_]+)\}/g;

/** What a test changes: the program that is started, the waits and where the temp folders go. */
export type CandidateOptions = {
  /** The command that starts the candidate (run in the worktree, in the platform's shell); default `bun <Sidecar.ts> ...`. */
  readonly launcher?: (start: { readonly port: number; readonly dataDir: string }) => string;
  readonly listenTimeoutMs?: number;
  readonly healthTimeoutMs?: number;
  /** The folder the candidate folders are made in; default the OS temp folder. */
  readonly tmpBase?: string;
  /** The root of the running install, which is never a candidate; default the git root of the host's working folder. */
  readonly liveRoot?: string;
};

type Candidate = {
  readonly id: string;
  readonly session: string;
  readonly processId: string;
  readonly port: number;
  readonly url: string;
  readonly folder: string;
  readonly dataDir: string;
  readonly logFile: string;
  readonly token: string;
  readonly worktree: string;
  readonly buildId: string;
};

const sessionKey = (conversationId: string | null): string => conversationId ?? "";
const json = (value: unknown): string => JSON.stringify(value, null, 2);
const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));
const slashed = (path: string): string => path.replaceAll("\\", "/");

function git(cwd: string, ...args: string[]): string | null {
  const run = spawnSync("git", args, { cwd, encoding: "utf8", windowsHide: true });
  return run.status === 0 ? run.stdout.trim() : null;
}

/** A launch token: `agha_launch_` and 43 letters and digits. */
function newToken(): string {
  let body = "";
  for (const byte of randomBytes(43)) {
    body += TOKEN_ALPHABET[byte % TOKEN_ALPHABET.length];
  }
  return `agha_launch_${body}`;
}

/** A free port on 127.0.0.1: bound on port 0, read, closed. */
function freePort(): Promise<number> {
  return new Promise((done, fail) => {
    const server = createServer();
    server.once("error", fail);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address !== null ? address.port : 0;
      server.close(() => (port > 0 ? done(port) : fail(new Error("no port"))));
    });
  });
}

/** The `listening` line of a log, as `{port, url}`. */
function listeningIn(text: string): { readonly port: number; readonly url: string } | null {
  for (const line of text.split(/\r?\n/)) {
    if (!line.startsWith("{")) {
      continue;
    }
    try {
      const value = JSON.parse(line) as { event?: unknown; port?: unknown; url?: unknown };
      if (value.event === "listening" && typeof value.port === "number" && typeof value.url === "string") {
        return { port: value.port, url: value.url };
      }
    } catch {
      // another line
    }
  }
  return null;
}

function readText(file: string): string {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return "";
  }
}

function lastLines(file: string, count: number): string[] {
  try {
    return tailLines(file, count).lines;
  } catch {
    return [];
  }
}

function removeFolder(folder: string): void {
  try {
    rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  } catch {
    // a file the OS still holds for a moment: it is a temp folder
  }
}

/** The verb and route of a catalogue method in an OpenAPI document (`x-method`), the first route when it has alternatives; null when there is none. */
export function routeOfMethod(openapi: unknown, method: string): { readonly verb: string; readonly route: string } | null {
  const paths = (openapi as { paths?: Record<string, Record<string, { "x-method"?: unknown }>> }).paths ?? {};
  for (const [route, operations] of Object.entries(paths)) {
    for (const [verb, operation] of Object.entries(operations)) {
      if (operation["x-method"] === method) {
        return { verb: verb.toUpperCase(), route };
      }
    }
  }
  return null;
}

/** The path, query and body of a request: `{name}` of the route from `params`; the rest in the query of a GET or DELETE, else in the JSON body. */
export function requestOf(verb: string, route: string, params: Readonly<Record<string, unknown>>): { readonly path: string; readonly query: string; readonly body: string | null } {
  const rest: Record<string, unknown> = { ...params };
  const path = route.replace(PATH_PARAM, (_whole, name: string) => {
    const value = rest[name];
    if (value === undefined || value === null || typeof value === "object") {
      throw new AiToolFailure(AiToolErrorKind.Input, "missing_param", `the route ${route} needs the param '${name}'`);
    }
    delete rest[name];
    return encodeURIComponent(String(value));
  });
  if (verb === "GET" || verb === "DELETE") {
    const query = new URLSearchParams();
    for (const [name, value] of Object.entries(rest)) {
      for (const one of Array.isArray(value) ? value : [value]) {
        query.append(name, typeof one === "object" ? JSON.stringify(one) : String(one));
      }
    }
    const text = query.toString();
    return { path, query: text === "" ? "" : `?${text}`, body: null };
  }
  return { path, query: "", body: JSON.stringify(rest) };
}

/** The candidates of one runtime, by session. */
export class CandidateRegistry {
  private readonly all = new Map<string, Candidate>();

  constructor(
    private readonly processes: ProcessRegistry,
    private readonly options: CandidateOptions = {},
  ) {}

  get listenTimeoutMs(): number {
    return this.options.listenTimeoutMs ?? LISTEN_TIMEOUT_MS;
  }

  get healthTimeoutMs(): number {
    return this.options.healthTimeoutMs ?? HEALTH_TIMEOUT_MS;
  }

  private liveRoot(): string | null {
    const root = this.options.liveRoot ?? git(process.cwd(), "rev-parse", "--show-toplevel");
    return root === null ? null : resolveReal(root);
  }

  async start(conversationId: string | null, shell: ShellSpec, worktree: string): Promise<Record<string, unknown>> {
    const root = git(worktree, "rev-parse", "--show-toplevel");
    if (root === null || resolveReal(root) !== resolveReal(worktree)) {
      throw new AiToolFailure(AiToolErrorKind.Input, "not_a_worktree", `'${worktree}' is not the root of a git work tree`);
    }
    if (!existsSync(join(worktree, SIDECAR))) {
      throw new AiToolFailure(AiToolErrorKind.Input, "not_a_checkout", `'${worktree}' has no ${SIDECAR}: it is not a checkout of this program`);
    }
    if (this.options.launcher === undefined && !existsSync(join(worktree, "node_modules"))) {
      throw new AiToolFailure(AiToolErrorKind.Input, "no_dependencies", `'${worktree}' has no node_modules: run "bun install --frozen-lockfile" there first (a new worktree has none)`);
    }
    if (this.liveRoot() === resolveReal(worktree)) {
      throw new AiToolFailure(AiToolErrorKind.Denied, "live_install", `'${worktree}' is the checkout this program runs from: a candidate is made from a task checkout`);
    }
    const sha = git(worktree, "rev-parse", "HEAD");
    if (sha === null) {
      throw new AiToolFailure(AiToolErrorKind.Input, "no_commit", `'${worktree}' has no commit to build the candidate from`);
    }
    const id = newShortId(8);
    const folder = join(this.options.tmpBase ?? tmpdir(), `${PROCESS_NAME_PREFIX}${id}`);
    const dataDir = join(folder, "data");
    const logFile = join(folder, "candidate.log");
    const port = await freePort();
    const token = newToken();
    const launcher = this.options.launcher ?? ((one) => `bun ${SIDECAR} --data "${slashed(one.dataDir)}" --port ${one.port} --exit-on-stdin-close --agent-model fake:scripted`);
    const started = await this.processes.start({
      conversationId,
      shell,
      command: launcher({ port, dataDir }),
      cwd: worktree,
      logFile,
      name: `${PROCESS_NAME_PREFIX}${id}`,
      env: {
        AGENT_HARNESS_LAUNCH_TOKEN: token,
        AGENT_HARNESS_MASTER_KEY: randomBytes(32).toString("hex"),
        AGENT_HARNESS_DATA_DIR: slashed(dataDir),
        AGENT_HARNESS_STORAGE_URL: `libsql:${slashed(join(dataDir, "agent.db"))}`,
        AGENT_HARNESS_PORT: String(port),
      },
    });
    this.processes.adopt(logFile);
    const fail = async (kind: AiToolErrorKind, code: string, message: string): Promise<never> => {
      const tail = lastLines(logFile, FAILURE_LINES).join("\n");
      await this.processes.stop(conversationId, started.id, 0).catch(() => undefined);
      removeFolder(dataDir);
      throw new AiToolFailure(kind, code, `${message}\nlog tail:\n${tail === "" ? "(empty)" : tail}`);
    };

    let listening: { readonly port: number; readonly url: string } | null = null;
    const listenDeadline = Date.now() + this.listenTimeoutMs;
    while (listening === null) {
      listening = listeningIn(readText(logFile));
      if (listening !== null) {
        break;
      }
      if (this.processes.status(conversationId, started.id).state !== "running") {
        return fail(AiToolErrorKind.Target, "candidate_exited", "the candidate ended before it listened");
      }
      if (Date.now() > listenDeadline) {
        return fail(AiToolErrorKind.Timeout, "candidate_timeout", `STALE: the candidate did not print its listening line in ${this.listenTimeoutMs} ms; it was stopped`);
      }
      await sleep(POLL_MS);
    }

    let reported: string | null = null;
    const healthDeadline = Date.now() + this.healthTimeoutMs;
    while (reported === null) {
      reported = await healthBuildId(listening.url);
      if (reported !== null) {
        break;
      }
      if (this.processes.status(conversationId, started.id).state !== "running") {
        return fail(AiToolErrorKind.Target, "candidate_exited", "the candidate ended before it was healthy");
      }
      if (Date.now() > healthDeadline) {
        return fail(AiToolErrorKind.Timeout, "candidate_timeout", `STALE: ${listening.url}/healthz was not healthy in ${this.healthTimeoutMs} ms; the candidate was stopped`);
      }
      await sleep(POLL_MS);
    }
    if (reported.replace(/-dirty$/, "") !== sha) {
      return fail(AiToolErrorKind.Target, "build_id_mismatch", `the candidate reports build ${reported}, the worktree is at ${sha}: it was not built from this checkout; it was stopped`);
    }

    this.all.set(id, { id, session: sessionKey(conversationId), processId: started.id, port: listening.port, url: listening.url, folder, dataDir, logFile, token, worktree, buildId: reported });
    return { id, pid: started.pid, url: listening.url, port: listening.port, logFile, dataDir, buildId: reported, worktree };
  }

  async stop(conversationId: string | null, id: string, graceMs: number): Promise<Record<string, unknown>> {
    const one = this.find(conversationId, id);
    const result = await this.processes.stop(conversationId, one.processId, graceMs);
    if (result.exited) {
      removeFolder(one.dataDir);
    }
    return { id, stopped: true, exited: result.exited, killed: result.killed, exitCode: result.exitCode };
  }

  async status(conversationId: string | null, id: string): Promise<Record<string, unknown>> {
    const one = this.find(conversationId, id);
    const info = this.processes.status(conversationId, one.processId);
    const health = info.state === "running" ? await healthBuildId(one.url) : null;
    return {
      id,
      state: info.state,
      pid: info.pid,
      exitCode: info.exitCode,
      uptimeSeconds: info.uptimeSeconds,
      url: one.url,
      port: one.port,
      worktree: one.worktree,
      buildId: one.buildId,
      healthy: health !== null,
      healthBuildId: health,
      logFile: one.logFile,
      lastLines: lastLines(one.logFile, STATUS_LINES),
    };
  }

  logs(conversationId: string | null, id: string, query: Parameters<typeof readLogText>[1]): string {
    return readLogText(this.find(conversationId, id).logFile, query);
  }

  async call(conversationId: string | null, id: string, method: string, params: Readonly<Record<string, unknown>>): Promise<string> {
    const one = this.find(conversationId, id);
    if (SHUTDOWN_METHOD.test(method)) {
      throw new AiToolFailure(AiToolErrorKind.Input, "use_candidate_stop", "a candidate is stopped with candidate_stop, not through the API");
    }
    let table: unknown;
    try {
      table = JSON.parse(readFileSync(join(one.worktree, ROUTE_TABLE), "utf8"));
    } catch {
      throw new AiToolFailure(AiToolErrorKind.Target, "no_route_table", `${ROUTE_TABLE} could not be read in the worktree`);
    }
    const route = routeOfMethod(table, method);
    if (route === null) {
      throw new AiToolFailure(AiToolErrorKind.Input, "unknown_method", `'${method}' is not a method of the candidate's catalogue (a name such as 'sessions.create')`);
    }
    const request = requestOf(route.verb, route.route, params);
    let response: Response;
    try {
      response = await fetch(`${one.url}${request.path}${request.query}`, {
        method: route.verb,
        headers: { Authorization: `Bearer ${one.token}`, Accept: "application/json", ...(request.body === null ? {} : { "Content-Type": "application/json" }) },
        ...(request.body === null ? {} : { body: request.body }),
        redirect: "manual",
        signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
      });
    } catch (error) {
      throw new AiToolFailure(AiToolErrorKind.Transport, "unreachable", `the candidate did not answer: ${error instanceof Error ? error.message : String(error)}`, { retryable: true });
    }
    const text = (await response.text()).replaceAll(one.token, "[token]");
    let body = text;
    try {
      body = JSON.stringify(JSON.parse(text), null, 2);
    } catch {
      // not JSON: shown as it is
    }
    return `HTTP ${response.status} ${route.verb} ${request.path}\n${shown(body, BODY_CHARS)}`;
  }

  /** What `candidate_view` needs of a handle (never the token). */
  target(conversationId: string | null, id: string): ViewTarget {
    const one = this.find(conversationId, id);
    return { url: one.url, folder: one.folder, worktree: one.worktree };
  }

  /** Stop what a session started. */
  async endSession(conversationId: string | null): Promise<void> {
    const session = sessionKey(conversationId);
    await Promise.all([...this.all.values()].filter((one) => one.session === session).map((one) => this.drop(one)));
    await this.processes.endSession(conversationId);
  }

  /** Stop everything: the runtime's end. */
  async closeAll(): Promise<void> {
    await Promise.all([...this.all.values()].map((one) => this.drop(one)));
  }

  private async drop(one: Candidate): Promise<void> {
    await this.processes.stop(one.session === "" ? null : one.session, one.processId, 0).catch(() => undefined);
    removeFolder(one.dataDir);
  }

  private find(conversationId: string | null, id: string): Candidate {
    const one = this.all.get(id);
    if (one === undefined || one.session !== sessionKey(conversationId)) {
      throw new AiToolFailure(AiToolErrorKind.Input, "not_found", `no candidate '${id}' in this session`);
    }
    return one;
  }
}

/** The `build_id` of a healthy `/healthz`, or null (not listening yet, not `ok`). */
async function healthBuildId(url: string): Promise<string | null> {
  try {
    const response = await fetch(`${url}/healthz`, { signal: AbortSignal.timeout(2_000), redirect: "manual" });
    if (response.status !== 200) {
      return null;
    }
    const envelope = (await response.json()) as { status?: unknown; build_id?: unknown; data?: { status?: unknown; build_id?: unknown } };
    const body = envelope.data ?? envelope;
    return body.status === "ok" ? String(body.build_id ?? "unknown") : null;
  } catch {
    return null;
  }
}

export type CandidateToolOptions = {
  readonly shell: ShellSpec;
  readonly checkouts?: (call: ToolCallContext) => readonly TaskCheckout[];
  /** The browser `candidate_view` uses (a test gives a fake). */
  readonly view?: CandidateViewOptions;
};

/** Register the six candidate tools that `serving` names, over `candidates`. */
export function registerCandidateTools(runtime: LocalRuntime, workspaceOf: (context: AiToolContext) => Workspace, candidates: CandidateRegistry, options: CandidateToolOptions, serving: ReadonlySet<string>): void {
  const serve = <S extends z.ZodObject>(declaration: AiToolOptions<S>): void => {
    if (serving.has(declaration.name)) {
      runtime.tool(declaration);
    }
  };
  const handle = z.string().min(1);

  serve({
    name: BuiltinTool.CandidateStart,
    description:
      "Start a candidate: a second copy of this program built from your task checkout (`worktree`, default your working folder), with a data folder, port, log and token of its own under the temp folder. " +
      "Waits until it listens and answers `/healthz` with the build of the worktree's commit, then answers `{id, pid, url, port, logFile, dataDir, buildId, worktree}` (never the token). " +
      "Read its log with `candidate_logs`, call it with `candidate_call`, end it with `candidate_stop`. A person approves each call.",
    input: z.object({ worktree: z.string().optional(), workdir: z.string().optional() }),
    access: AiToolAccess.Delete,
    timeoutSeconds: Math.ceil((candidates.listenTimeoutMs + candidates.healthTimeoutMs) / 1000) + 30,
    run: async ({ worktree, workdir }, context) => {
      const folder = await workdirOfAsync(workspaceOf(context), worktree ?? workdir, options.checkouts?.(toolCallContext(context.conversationId, context.caller)) ?? []);
      return json(await candidates.start(context.conversationId, options.shell, folder));
    },
  });

  serve({
    name: BuiltinTool.CandidateStop,
    description:
      "Stop a candidate you started: its stdin is closed, it gets `grace_seconds` (default 10) to end, then it and what it started are killed, and its data folder is deleted. " +
      "Answers `{id, stopped, exited, killed, exitCode}`; stopping twice is harmless.",
    input: z.object({ id: handle, grace_seconds: z.number().int().min(0).max(MAX_GRACE_SECONDS).default(DEFAULT_GRACE_SECONDS) }),
    access: AiToolAccess.Delete,
    timeoutSeconds: MAX_GRACE_SECONDS + 30,
    run: async ({ id, grace_seconds: grace }, context) => json(await candidates.stop(context.conversationId, id, grace * 1000)),
  });

  serve({
    name: BuiltinTool.CandidateStatus,
    description: "One candidate you started: running or exited, pid, url, the build it reports, whether `/healthz` answers now, and the last lines of its log.",
    input: z.object({ id: handle }),
    access: AiToolAccess.Read,
    run: async ({ id }, context) => json(await candidates.status(context.conversationId, id)),
  });

  serve({
    name: BuiltinTool.CandidateLogs,
    description:
      "Read a candidate's log as `log_read` does: the last `tail` lines (default 200), or up to `limit` lines from byte `offset`; `level` (debug, info, warn, error), `since` and `until` (ISO times) filter. " +
      "The answer ends with `[next_offset: N]`.",
    input: z.object({
      id: handle,
      tail: z.number().int().min(1).max(LOG_MAX_LINES).default(LOG_DEFAULT_TAIL),
      level: z.enum([LogLevel.Debug, LogLevel.Info, LogLevel.Warn, LogLevel.Error]).optional(),
      since: z.string().optional(),
      until: z.string().optional(),
      offset: z.number().int().min(0).optional(),
      limit: z.number().int().min(1).max(LOG_MAX_LINES).default(LOG_DEFAULT_TAIL),
    }),
    access: AiToolAccess.Read,
    run: ({ id, tail, level, since, until, offset, limit }, context) =>
      candidates.logs(context.conversationId, id, { tail, limit, ...(level === undefined ? {} : { level }), ...(since === undefined ? {} : { since }), ...(until === undefined ? {} : { until }), ...(offset === undefined ? {} : { offset }) }),
  });

  serve({
    name: BuiltinTool.CandidateCall,
    description:
      "Call a method of a candidate's API with its own token, to its own URL only: `method` is a catalogue name such as `sessions.create`, `params` its params (path params, query and body together). " +
      "Answers the HTTP status and the JSON body (cut when long; the token is never shown). Stopping the candidate is `candidate_stop`, not a call. A person approves each call.",
    input: z.object({ id: handle, method: z.string().min(1), params: z.record(z.string(), z.unknown()).default({}) }),
    access: AiToolAccess.Delete,
    timeoutSeconds: CALL_TIMEOUT_MS / 1000 + 10,
    run: ({ id, method, params }, context) => candidates.call(context.conversationId, id, method, params),
  });

  registerCandidateView(runtime, (conversationId, id) => candidates.target(conversationId, id), options.view ?? {}, serving);
}
