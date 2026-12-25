import type { WriteGate } from "./WriterGate";
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { closeSync, mkdirSync, openSync } from "node:fs";
import { dirname, join } from "node:path";

import { newShortId } from "@agent-harness/core";
import { z } from "zod";

import { HARNESS_NAME } from "@agent-harness/core";

import { AiToolAccess, AiToolErrorKind } from "./Contract";
import { BuiltinTool } from "./BuiltinNames";
import { workdirOfAsync } from "./Bash";
import type { TaskCheckout } from "./Bash";
import { resolveReal } from "./FilePaths";
import type { Workspace } from "./FilePaths";
import { AiToolFailure } from "./Local";
import type { AiToolContext, AiToolOptions, LocalRuntime } from "./Local";
import { tailLines } from "./LogRead";
import { killTree, scrubbedEnvironment, shellArgv } from "./Shell";
import type { ShellSpec } from "./Shell";
import { shellUnavailableText } from "./ShellHints";
import { SECRET_ENV_NAMES } from "./ShellRules";
import { toolCallContext } from "./Workspaces";
import type { ToolCallContext } from "./Workspaces";


export const PROCESS_NAME_PREFIX = `${HARNESS_NAME}-candidate-`;
const DEFAULT_GRACE_SECONDS = 10;
const MAX_GRACE_SECONDS = 60;
const MAX_PER_SESSION = 8;
const KILL_WAIT_MS = 5_000;
const STATUS_LINES = 20;
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,99}$/;

export const ProcessState = { Running: "running", Exited: "exited" } as const;
export type ProcessState = (typeof ProcessState)[keyof typeof ProcessState];

/** Told when a process starts and when it ends; a host subscribes, the registry knows no host. */
export type ProcessChange = {
  readonly state: ProcessState;
  readonly conversationId: string | null;
  readonly processId: string;
};
export type ProcessListener = (change: ProcessChange) => void;

export type ProcessSpec = {
  readonly conversationId: string | null;
  readonly shell: ShellSpec;
  readonly command: string;
  readonly cwd: string;
  readonly logFile: string;
  readonly name?: string;
  readonly env?: Readonly<Record<string, string>>;
};

export type ProcessInfo = {
  readonly id: string;
  readonly name: string;
  readonly pid: number;
  readonly logFile: string;
  readonly state: ProcessState;
  readonly exitCode: number | null;
  readonly uptimeSeconds: number;
};

export type StopResult = { readonly id: string; readonly exited: boolean; readonly killed: boolean; readonly exitCode: number | null };

type Entry = {
  readonly id: string;
  readonly name: string;
  readonly pid: number;
  readonly logFile: string;
  readonly session: string;
  readonly child: ChildProcess;
  readonly startedAt: number;
  readonly done: Promise<void>;
  exited: boolean;
  exitCode: number | null;
  endedAt: number | null;
};

const sessionKey = (conversationId: string | null): string => conversationId ?? "";

export class ProcessRegistry {
  private readonly entries = new Map<string, Entry>();
  private readonly logs = new Set<string>();

  constructor(private readonly onChange: ProcessListener = () => undefined) {}

  async start(spec: ProcessSpec): Promise<ProcessInfo> {
    const session = sessionKey(spec.conversationId);
    if ([...this.entries.values()].filter((one) => one.session === session && !one.exited).length >= MAX_PER_SESSION) {
      throw new AiToolFailure(AiToolErrorKind.Input, "too_many_processes", `a session may have ${MAX_PER_SESSION} running processes: stop one first`);
    }
    const id = newShortId(8);
    const name = spec.name ?? `${PROCESS_NAME_PREFIX}${id}`;
    mkdirSync(dirname(spec.logFile), { recursive: true });
    const log = openSync(spec.logFile, "a");
    const [executable, ...args] = shellArgv(spec.shell, spec.command);
    let child: ChildProcess;
    try {
      child = spawn(executable as string, args, {
        cwd: spec.cwd,
        env: { ...scrubbedEnvironment(), ...spec.env },
        stdio: ["pipe", log, log],
        windowsHide: true,
        detached: process.platform !== "win32",
      });
    } finally {
      closeSync(log);
    }
    await new Promise<void>((done, fail) => {
      child.once("spawn", () => done());
      child.once("error", fail);
    }).catch((error: unknown) => {
      throw new AiToolFailure(AiToolErrorKind.Target, "shell_unavailable", shellUnavailableText(spec.shell, spec.cwd, error));
    });
    child.stdin?.on("error", () => undefined);
    const entry: Entry = {
      id,
      name,
      pid: child.pid as number,
      logFile: spec.logFile,
      session,
      child,
      startedAt: Date.now(),
      exited: false,
      exitCode: null,
      endedAt: null,
      done: new Promise<void>((finished) => {
        child.once("exit", (code) => {
          entry.exited = true;
          entry.exitCode = code;
          entry.endedAt = Date.now();
          finished();
          this.onChange({ state: ProcessState.Exited, conversationId: spec.conversationId, processId: id });
        });
      }),
    };
    this.entries.set(id, entry);
    this.logs.add(resolveReal(spec.logFile));
    this.onChange({ state: ProcessState.Running, conversationId: spec.conversationId, processId: id });
    return this.info(entry);
  }

  adopt(path: string): void {
    this.logs.add(resolveReal(path));
  }

  ownsLog(path: string): boolean {
    return this.logs.has(path);
  }

  list(conversationId: string | null): ProcessInfo[] {
    return [...this.entries.values()].filter((one) => one.session === sessionKey(conversationId)).map((one) => this.info(one));
  }

  status(conversationId: string | null, id: string): ProcessInfo & { readonly lastLines: string[] } {
    const entry = this.find(conversationId, id);
    let lastLines: string[] = [];
    try {
      lastLines = tailLines(entry.logFile, STATUS_LINES).lines;
    } catch {
      lastLines = [];
    }
    return { ...this.info(entry), lastLines };
  }

  async stop(conversationId: string | null, id: string, graceMs: number): Promise<StopResult> {
    const entry = this.find(conversationId, id);
    return this.end(entry, graceMs);
  }

  async endSession(conversationId: string | null): Promise<void> {
    const mine = [...this.entries.values()].filter((one) => one.session === sessionKey(conversationId) && !one.exited);
    await Promise.all(mine.map((one) => this.end(one, 0)));
  }

  async closeAll(): Promise<void> {
    await Promise.all([...this.entries.values()].filter((one) => !one.exited).map((one) => this.end(one, 0)));
  }

  private async end(entry: Entry, graceMs: number): Promise<StopResult> {
    if (entry.exited) {
      return { id: entry.id, exited: true, killed: false, exitCode: entry.exitCode };
    }
    try {
      entry.child.stdin?.end();
    } catch {
    }
    if (graceMs > 0) {
      await Promise.race([entry.done, new Promise<void>((done) => setTimeout(done, graceMs).unref())]);
    }
    if (entry.exited) {
      return { id: entry.id, exited: true, killed: false, exitCode: entry.exitCode };
    }
    killTree(entry.pid);
    await Promise.race([entry.done, new Promise<void>((done) => setTimeout(done, KILL_WAIT_MS).unref())]);
    return { id: entry.id, exited: entry.exited, killed: true, exitCode: entry.exitCode };
  }

  private find(conversationId: string | null, id: string): Entry {
    const entry = this.entries.get(id);
    if (entry === undefined || entry.session !== sessionKey(conversationId)) {
      throw new AiToolFailure(AiToolErrorKind.Input, "not_found", `no process '${id}' in this session`);
    }
    return entry;
  }

  private info(entry: Entry): ProcessInfo {
    return {
      id: entry.id,
      name: entry.name,
      pid: entry.pid,
      logFile: entry.logFile,
      state: entry.exited ? ProcessState.Exited : ProcessState.Running,
      exitCode: entry.exitCode,
      uptimeSeconds: Math.round(((entry.endedAt ?? Date.now()) - entry.startedAt) / 100) / 10,
    };
  }
}

export type ProcessToolOptions = {
  readonly gate?: WriteGate;
  readonly shell: ShellSpec;
  readonly checkouts?: (call: ToolCallContext) => readonly TaskCheckout[];
};

function allowedEnv(env: Readonly<Record<string, string>> | undefined): Record<string, string> {
  const kept: Record<string, string> = {};
  for (const [name, value] of Object.entries(env ?? {})) {
    if (!ENV_NAME.test(name) || SECRET_ENV_NAMES.some((pattern) => pattern.test(name))) {
      throw new AiToolFailure(AiToolErrorKind.Input, "env_not_allowed", `the variable '${name}' is not allowed: a credential is never handed to a process`);
    }
    kept[name] = value;
  }
  return kept;
}

const json = (value: unknown): string => JSON.stringify(value, null, 2);

export function registerProcessTools(runtime: LocalRuntime, workspaceOf: (context: AiToolContext) => Workspace, registry: ProcessRegistry, options: ProcessToolOptions, serving: ReadonlySet<string>): void {
  const serve = <S extends z.ZodObject>(declaration: AiToolOptions<S>): void => {
    if (serving.has(declaration.name)) {
      runtime.tool(declaration);
    }
  };
  serve({
    name: BuiltinTool.ProcessStart,
    description:
      "Start a long-lived process (a server, a watcher) in the platform's shell and return at once with its `id`, `pid` and `logFile`. It keeps running after this call, " +
      "its stdout and stderr go to the log file (read it with `log_read`), and its stdin is open until you stop it. `workdir` is the folder to run in, as for `bash`; " +
      "`env` adds variables (never a credential). `name` defaults to `" + PROCESS_NAME_PREFIX + "<id>`. A person approves each call.",
    input: z.object({ command: z.string().min(1), name: z.string().regex(NAME).optional(), workdir: z.string().optional(), env: z.record(z.string(), z.string()).optional() }),
    access: AiToolAccess.Delete,
    run: async ({ command, name, workdir, env }, context) => {
      options.gate?.(context);
      const workspace = workspaceOf(context);
      const cwd = await workdirOfAsync(workspace, workdir, options.checkouts?.(toolCallContext(context.conversationId, context.caller)) ?? []);
      const extra = allowedEnv(env);
      const stamp = newShortId(6);
      const logFile = join(workspace.root, "process-logs", `${name ?? "process"}-${stamp}.log`);
      const started = await registry.start({ conversationId: context.conversationId, shell: options.shell, command, cwd, logFile, env: extra, ...(name === undefined ? {} : { name }) });
      return json({ id: started.id, pid: started.pid, logFile: started.logFile, name: started.name });
    },
  });

  serve({
    name: BuiltinTool.ProcessStop,
    description:
      "Stop a process you started: its stdin is closed first, it gets `grace_seconds` (default 10) to end by itself, then it and everything it started are killed. " +
      "Answers `{id, exited, killed, exitCode}`.",
    input: z.object({ id: z.string().min(1), grace_seconds: z.number().int().min(0).max(MAX_GRACE_SECONDS).default(DEFAULT_GRACE_SECONDS) }),
    access: AiToolAccess.Delete,
    timeoutSeconds: MAX_GRACE_SECONDS + 30,
    run: async ({ id, grace_seconds: grace }, context) => json(await registry.stop(context.conversationId, id, grace * 1000)),
  });

  serve({
    name: BuiltinTool.ProcessList,
    description: "The processes you started in this session, running or ended, with their id, name, pid, state, exit code and uptime.",
    access: AiToolAccess.Read,
    run: (_input, context) => json(registry.list(context.conversationId)),
  });

  serve({
    name: BuiltinTool.ProcessStatus,
    description: "One process you started: running or exited, pid, exit code, uptime, its log file and the last lines of its log.",
    input: z.object({ id: z.string().min(1) }),
    access: AiToolAccess.Read,
    run: ({ id }, context) => json(registry.status(context.conversationId, id)),
  });
}

