import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync, openSync, readSync, closeSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";

import { AiFileSchema } from "@agent-harness/core";
import type { AgentTerminalPort } from "@agent-harness/core";
import { z } from "zod";

import { systemClock, type IClock } from "@agent-harness/core/Clock";
import { shown } from "@agent-harness/core/Truncate";
import { AiToolAccess, AiToolApproval, AiToolErrorKind } from "./Contract";
import { registerFileRead, registerFileWrite } from "./FileTools";
import { BuiltinTool, CANDIDATE_TOOLS, DEFAULT_BUILTIN_TOOLS, PROCESS_TOOLS, TERMINAL_TOOLS } from "./BuiltinNames";
import { registerMoveFile } from "./MoveFile";
import { registerFileSearch } from "./FileSearch";
import { SKIPPED, Workspace, holdsSecrets, posix } from "./FilePaths";
import { fnmatchCase } from "./Fnmatch";
import { AiToolFailure, AiToolFiles, LocalRuntime } from "./Local";
import type { AiToolContext, AiToolOptions } from "./Local";
import { registerBash } from "./Bash";
import { CandidateRegistry, registerCandidateTools } from "./Candidates";
import type { CandidateOptions } from "./Candidates";
import type { CandidateViewOptions } from "./CandidateView";
import { registerLogRead } from "./LogRead";
import { ProcessRegistry, registerProcessTools } from "./Processes";
import { registerTerminalTools } from "./Terminals";
import type { TaskCheckout } from "./Bash";
import { writeGateOf } from "./WriterGate";
import type { WriteRefusal } from "./WriterGate";
import { chooseShell } from "./Shell";
import type { ShellSpec } from "./Shell";
import { toolCallContext } from "./Workspaces";
import type { ToolCallContext, WorkspaceFolders, WorkspaceResolver } from "./Workspaces";

export { holdsSecrets };

/**
 * Built-in local tools: a shell command in the working folder (`bash`, the only one served by default) and, when listed in `tools`, files under a
 * working folder, HTTP GET to allowed hosts and the time.
 *
 * Real tools that return real results, so the loop's tool round trips can be exercised with no MCP server:
 *
 * | Tool | Access | Approval |
 * |---|---|---|
 * | `bash(command, workdir, timeout_seconds)` | **delete** (a command can change anything) | **call**; a read-only command runs unasked (`Bash.ts`, `ShellRisk.ts`) |
 * | `current_time(timezone)` | read | none |
 * | `file_read(op, path, ...)`: `list`, `read`, `image` | read | none (`FileTools.ts`) |
 * | `file_write(op, path, ...)`: `write`, `edit` | **delete** (it may overwrite or change a file) | **call**: a person approves each call (`FileTools.ts`, `EditFile.ts`) |
 * | `move_file(from, to)` | **delete** (it removes the source) | **call**, as `file_write` (`MoveFile.ts`) |
 * | `glob(pattern, path)`, `grep(pattern, path, ...)` | read | none (`FileSearch.ts`) |
 * | `http_get(url)` | read | **call**: what it fetches is the model's choice |
 * | `terminal_open(cwd, shell, title)` | **delete** (it starts a shell) | **call** (`Terminals.ts`); served only with the `terminals` option |
 * | `terminal_send(id, text, enter, interrupt)` | **delete** (it types into a shell) | **call**; a read-only command runs unasked (`terminalSendUnasked`) |
 * | `terminal_run(id, command, timeout_seconds)` | **delete** (it types into a shell) | **call**; a read-only command runs unasked (`terminalRunUnasked`) |
 * | `terminal_list()`, `terminal_read(id, ...)`, `terminal_wait(id, until, ...)` | read | none |
 *
 * The tools served by default are `DEFAULT_BUILTIN_TOOLS` (`BuiltinNames.ts`): `bash`. The file tools, `http_get` and `current_time` only when listed in `tools`.
 *
 * Every path of a file tool is confined to the working folder and the folders a person added (`FilePaths.ts`): a path that resolves outside them, through `..` or a link, is refused. `http_get` is
 * GET only, `https` only, to `hosts` and their subdomains only, with the body cut to `maxChars`. Time comes from the
 * injected `Clock`, and HTTP through an injectable `fetch`, so the tests need neither the wall clock nor the network.
 * The tools' input names are what the model reads, so they stay as the Python wrote them (`max_characters`).
 */

/** Public JSON APIs that need no key, so a probe can call something real out of the box. */
export const DEFAULT_HOSTS: readonly string[] = ["api.github.com", "api.open-meteo.com", "date.nager.at", "httpbin.org"];

/** The ISO form of `date` in `timeZone`, as Python's `isoformat(timespec="seconds")`, and the weekday there. */
function inZone(date: Date, timeZone: string): { iso: string; weekday: string } {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    weekday: "long",
    timeZoneName: "longOffset",
  }).formatToParts(date);
  const get = (type: string): string => parts.find((part) => part.type === type)?.value ?? "";
  const offset = get("timeZoneName").replace("GMT", "") || "+00:00";
  const iso = `${get("year")}-${get("month")}-${get("day")}T${get("hour")}:${get("minute")}:${get("second")}${offset}`;
  return { iso, weekday: get("weekday") };
}

function readHead(file: string, bytes: number): Buffer {
  const handle = openSync(file, "r");
  try {
    const buffer = Buffer.alloc(bytes);
    const read = readSync(handle, buffer, 0, bytes, 0);
    return buffer.subarray(0, read);
  } finally {
    closeSync(handle);
  }
}

export type BuiltinOptions = {
  clock?: IClock;
  hosts?: Iterable<string>;
  /** Where `http_get` goes: the global `fetch`, or a fake. */
  fetch?: typeof fetch;
  maxChars?: number;
  /** Which tools to serve; default `DEFAULT_BUILTIN_TOOLS` (`bash`). The file tools, `http_get` and `current_time` are served only when listed. */
  tools?: Iterable<BuiltinTool>;
  /** How long a `grep` may run, in milliseconds, and the clock it reads (a test's own). */
  searchBudgetMs?: number;
  searchNow?: () => number;
  /** The folders a person added next to the working folder, read on every call (a change applies to the next one). */
  folders?: WorkspaceFolders;
  /** The shell `bash` runs in; default the platform's (`chooseShell`). A test gives its own. */
  shell?: ShellSpec;
  /** The task folders' checkouts of a call's session: `bash` refuses a `workdir` in a linked checkout of one of them. */
  checkouts?: (call: ToolCallContext) => readonly TaskCheckout[];
  /** The one-writer hook (`WriterGate.ts`): the writer session id when the call's session must not write, else null. Write tools and `bash` commands that write are then refused with `task_folder_writer_busy`. */
  writeRefusal?: WriteRefusal;
  /** The folder that keeps the whole output of a `bash` command whose output was cut (`<spillDir>/<session>/`); without it the output is only cut. */
  spillDir?: string;
  /** How `candidate_start` starts a candidate and how long it waits (a test gives a small fake program). */
  candidates?: CandidateOptions;
  /** The browser driver of `candidate_view` (default: `playwright-core` over an installed Edge or Chrome; a test gives a fake). */
  candidateView?: CandidateViewOptions;
  /**
   * The terminal tools' port for a call's session (`AgentTerminalPort`): the host's, bound to the session and its caller; null when
   * terminals are off for it. Left out, the terminal tools are not served.
   */
  terminals?: (call: ToolCallContext) => AgentTerminalPort | null;
};

/** The built-in runtime: it owns the processes `process_start` made and the candidates `candidate_start` made, and kills them when it is closed (the host's shutdown) or a session ends. */
export class BuiltinRuntime extends LocalRuntime {
  readonly processes = new ProcessRegistry();
  readonly candidates: CandidateRegistry;

  constructor(candidateOptions: CandidateOptions = {}) {
    super();
    this.candidates = new CandidateRegistry(this.processes, candidateOptions);
  }

  async aclose(): Promise<void> {
    await this.candidates.closeAll();
    await this.processes.closeAll();
  }
}

/**
 * A `LocalRuntime` with the built-in tools (`options.tools`, default `DEFAULT_BUILTIN_TOOLS`), file paths and the shell's cwd confined to a working folder.
 *
 * `root` is either a fixed folder (the library's form: every call works there, and the folder is not created), or a resolver
 * `(context) => absolute folder` called on every call with the session that made it (`Workspaces.ts`: a folder per session,
 * created on the first call that reaches it).
 */
export function builtinTools(root: string | WorkspaceResolver, options: BuiltinOptions = {}): BuiltinRuntime {
  const clock = options.clock ?? systemClock;
  const maxChars = options.maxChars ?? 20_000;
  const doFetch = options.fetch ?? fetch;
  const serving = new Set<BuiltinTool>(options.tools ?? DEFAULT_BUILTIN_TOOLS);
  const fixed = typeof root === "string" ? new Workspace(root, false) : null;
  // the working folder of a call: the fixed one, or the resolver's for the session that made it (made on first use)
  const added = (call: ToolCallContext): readonly string[] => (options.folders?.(call) ?? []).map((folder) => folder.path);
  const workspaceOf = (context: AiToolContext): Workspace => {
    const call = toolCallContext(context.conversationId, context.caller);
    return fixed === null ? new Workspace((root as WorkspaceResolver)(call), true, added(call)) : new Workspace(fixed.root, false, added(call));
  };
  const gate = writeGateOf(options.writeRefusal);
  const allowed = [...(options.hosts ?? DEFAULT_HOSTS)].map((host) => host.toLowerCase());
  const runtime = new BuiltinRuntime(options.candidates);
  const serve = <S extends z.ZodObject>(declaration: AiToolOptions<S>): void => {
    if (serving.has(declaration.name as BuiltinTool)) {
      runtime.tool(declaration);
    }
  };

  const isDirectory = (path: string): boolean => {
    try {
      return statSync(path).isDirectory();
    } catch {
      return false;
    }
  };

  if (serving.has(BuiltinTool.Bash)) {
    registerBash(runtime, workspaceOf, BuiltinTool.Bash, { shell: options.shell ?? chooseShell(), gate, ...(options.checkouts === undefined ? {} : { checkouts: options.checkouts }), ...(options.spillDir === undefined ? {} : { spillDir: options.spillDir }) });
  }

  serve({
    name: BuiltinTool.CurrentTime,
    description: "The current date and time in an IANA timezone, such as `Europe/Lisbon` or `UTC`.",
    input: z.object({ timezone: z.string().default("UTC") }),
    access: AiToolAccess.Read,
    run: async ({ timezone }) => {
      let zoned: { iso: string; weekday: string };
      try {
        zoned = inZone(clock.now(), timezone);
      } catch {
        throw new AiToolFailure(AiToolErrorKind.Input, "unknown_timezone", `no timezone '${timezone}'`);
      }
      return `${zoned.iso} (${zoned.weekday}, ${timezone})`;
    },
  });

  if (serving.has(BuiltinTool.FileRead)) {
    registerFileRead(runtime, workspaceOf, maxChars);
  }
  if (serving.has(BuiltinTool.FileWrite)) {
    registerFileWrite(runtime, workspaceOf, gate);
  }
  if (serving.has(BuiltinTool.MoveFile)) {
    registerMoveFile(runtime, workspaceOf, gate);
  }
  if (PROCESS_TOOLS.some((name) => name !== BuiltinTool.LogRead && serving.has(name))) {
    registerProcessTools(runtime, workspaceOf, runtime.processes, { shell: options.shell ?? chooseShell(), gate, ...(options.checkouts === undefined ? {} : { checkouts: options.checkouts }) }, serving);
  }
  if (CANDIDATE_TOOLS.some((name) => serving.has(name))) {
    registerCandidateTools(runtime, workspaceOf, runtime.candidates, { shell: options.shell ?? chooseShell(), ...(options.checkouts === undefined ? {} : { checkouts: options.checkouts }), ...(options.candidateView === undefined ? {} : { view: options.candidateView }) }, serving);
  }
  const terminals = options.terminals;
  if (terminals !== undefined && TERMINAL_TOOLS.some((name) => serving.has(name))) {
    registerTerminalTools(runtime, (context) => terminals(toolCallContext(context.conversationId, context.caller)), serving);
  }
  if (serving.has(BuiltinTool.LogRead)) {
    registerLogRead(runtime, workspaceOf, runtime.processes);
  }
  registerFileSearch(runtime, workspaceOf, { ...(options.searchBudgetMs === undefined ? {} : { budgetMs: options.searchBudgetMs }), ...(options.searchNow === undefined ? {} : { now: options.searchNow }) }, serving);

  // a read that asks anyway: what it fetches is chosen by the model, and a URL can carry what was read out (a query
  // string to an echo or log endpoint), so a read followed by a fetch is never unprompted
  serve({
    name: BuiltinTool.HttpGet,
    description: "GET an https URL on an allowed host and return its status, content type and body.",
    input: z.object({ url: z.string() }),
    access: AiToolAccess.Read,
    approval: AiToolApproval.Call,
    timeoutSeconds: 20,
    run: async ({ url }) => {
      let parts: URL | null = null;
      try {
        parts = new URL(url);
      } catch {
        parts = null;
      }
      if (parts === null || parts.protocol !== "https:") {
        throw new AiToolFailure(AiToolErrorKind.Input, "not_https", "only https URLs are fetched");
      }
      const host = parts.hostname.toLowerCase();
      if (!allowed.some((allowedHost) => host === allowedHost || host.endsWith(`.${allowedHost}`))) {
        throw new AiToolFailure(
          AiToolErrorKind.Denied,
          "host_not_allowed",
          `'${host}' is not in [${allowed.map((h) => `'${h}'`).join(", ")}]`,
        );
      }
      let status: number;
      let kind: string;
      const received: Uint8Array[] = [];
      try {
        const response = await doFetch(url, {
          method: "GET",
          headers: { "User-Agent": "agent-kit/builtin-tools" },
          redirect: "manual",
          signal: AbortSignal.timeout(15_000),
        });
        status = response.status;
        kind = response.headers.get("content-type") ?? "unknown";
        let size = 0;
        const reader = response.body?.getReader();
        // a body is read only as far as it can be shown
        while (reader !== undefined) {
          const piece = await reader.read();
          if (piece.done) {
            break;
          }
          received.push(piece.value);
          size += piece.value.length;
          if (size > maxChars * 4) {
            await reader.cancel();
            break;
          }
        }
      } catch (error) {
        const message = error instanceof Error ? error.message || error.name : String(error);
        throw new AiToolFailure(AiToolErrorKind.Transport, "unreachable", message, { retryable: true });
      }
      const body = new TextDecoder("utf-8").decode(Buffer.concat(received));
      return `HTTP ${status} | ${kind}\n\n${shown(body, maxChars)}`;
    },
  });

  return runtime;
}
