import { access, mkdir, open, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join, relative } from "node:path";

import { AiFileSchema } from "@agent-harness/core";
import type { AgentTerminalPort } from "@agent-harness/core";
import { z } from "zod";

import { systemClock, type IClock } from "@agent-harness/core/Clock";
import { shown } from "@agent-harness/core/Truncate";
import { AiToolAccess, AiToolApproval, AiToolErrorKind } from "./Contract";
import { registerEditFile } from "./EditFile";
import { BuiltinTool, CANDIDATE_TOOLS, DEFAULT_BUILTIN_TOOLS, PROCESS_TOOLS, TERMINAL_TOOLS } from "./BuiltinNames";
import { registerMoveFile } from "./MoveFile";
import { registerFileSearch } from "./FileSearch";
import { SKIPPED, Workspace, holdsSecrets, posix } from "./FilePaths";
import { fnmatchCase } from "./Fnmatch";
import { AiToolFailure, AiToolFiles, LocalRuntime } from "./Local";
import { MAX_VIEW_IMAGE_BYTES, sniffImage } from "./ViewImage";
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
 * | `list_files(path, pattern, recursive)` | read | none |
 * | `read_file(path, offset, max_characters)` | read | none |
 * | `write_file(path, content, overwrite)` | **delete** (it may overwrite) | **call**: a person approves each call |
 * | `edit_file(path, old_text, new_text, replace_all)` | **delete** (it changes a file) | **call**, as `write_file` (`EditFile.ts`) |
 * | `move_file(from, to)` | **delete** (it removes the source) | **call**, as `write_file` (`MoveFile.ts`) |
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

async function readHead(file: string, bytes: number): Promise<Buffer> {
  const handle = await open(file, "r");
  try {
    const buffer = Buffer.alloc(bytes);
    const { bytesRead } = await handle.read(buffer, 0, bytes, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

const exists = async (path: string): Promise<boolean> => await access(path).then(() => true, () => false);

/** A walk gives the event loop a turn after this many entries (FileSearch.ts does the same for glob and grep). */
const LIST_YIELD_ENTRIES = 200;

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

  const isDirectory = async (path: string): Promise<boolean> => {
    try {
      return (await stat(path)).isDirectory();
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

  serve({
    name: BuiltinTool.ListFiles,
    description:
      "The files and folders under a folder of your working folder; folders end with `/`. `pattern` is a glob on the name, " +
      "such as `*.md`; `recursive` walks every folder below.",
    input: z.object({
      path: z.string().default("."),
      pattern: z.string().default("*"),
      recursive: z.boolean().default(false),
      limit: z.number().int().default(200),
    }),
    access: AiToolAccess.Read,
    run: async ({ path, pattern, recursive, limit }, context) => {
      const workspace = workspaceOf(context);
      const folder = workspace.inside(path);
      if (!(await isDirectory(folder))) {
        throw new AiToolFailure(AiToolErrorKind.Input, "not_a_folder", `'${path}' is not a folder`);
      }
      const entries: string[] = [];
      const walk = async (directory: string): Promise<void> => {
        for (const entry of await readdir(directory, { withFileTypes: true })) {
          const full = join(directory, entry.name);
          if (SKIPPED.has(entry.name)) {
            continue;
          }
          entries.push(full);
          if (entries.length % LIST_YIELD_ENTRIES === 0) {
            await new Promise<void>((resolve) => setImmediate(resolve));
          }
          if (recursive && entry.isDirectory()) {
            await walk(full);
          }
        }
      };
      await walk(folder);
      // by relative path, ignoring case, so the listing is the same on every platform
      entries.sort((a, b) => {
        const left = posix(relative(folder, a)).toLowerCase();
        const right = posix(relative(folder, b)).toLowerCase();
        return left < right ? -1 : left > right ? 1 : 0;
      });
      const found: string[] = [];
      for (const entry of entries) {
        if (!fnmatchCase(basename(entry), pattern)) {
          continue;
        }
        found.push(workspace.relativePath(entry) + ((await isDirectory(entry)) ? "/" : ""));
        if (found.length >= limit) {
          found.push(`... (stopped at ${limit})`);
          break;
        }
      }
      return found.join("\n") || "(nothing matches)";
    },
  });

  serve({
    name: BuiltinTool.ReadFile,
    description: "A text file (never a folder: `list_files` shows what a folder holds) of your working folder, from character `offset`, at most `max_characters` of it.",
    input: z.object({
      path: z.string(),
      offset: z.number().int().default(0),
      max_characters: z.number().int().default(maxChars),
    }),
    access: AiToolAccess.Read,
    run: async ({ path, offset, max_characters: maxCharacters }, context) => {
      const workspace = workspaceOf(context);
      const file = workspace.inside(path);
      let isFile = false;
      try {
        isFile = (await stat(file)).isFile();
      } catch {
        isFile = false;
      }
      if (!isFile) {
        const hint = (await isDirectory(file)) ? "; it is a folder, use list_files to see what it holds" : "";
        throw new AiToolFailure(AiToolErrorKind.Input, "not_a_file", `'${path}' is not a file${hint}`);
      }
      if (holdsSecrets(workspace.insideRoot(file))) {
        // a read is never asked about, so what it may read must not hold secrets (tokens in a remote, a `.env`)
        throw new AiToolFailure(AiToolErrorKind.Denied, "secret_path", `'${path}' is not readable`);
      }
      const wanted = Math.min(maxCharacters, maxChars);
      const start = Math.max(0, offset);
      let text: string;
      try {
        // only as far as asked: a read never loads a whole large file (a character is at most four bytes)
        const head = await readHead(file, (start + wanted + 1) * 4);
        text = new TextDecoder("utf-8", { fatal: true }).decode(head, { stream: true }).slice(0, start + wanted + 1);
      } catch {
        throw new AiToolFailure(AiToolErrorKind.Input, "not_text", `'${path}' is not UTF-8 text`);
      }
      const chunk = text.slice(start, start + wanted);
      const more = text.length > start + wanted;
      return chunk + (more ? `\n... (more; read on from offset ${start + chunk.length})` : "");
    },
  });

  serve({
    name: BuiltinTool.ViewImage,
    description: "Look at an image file (PNG, JPEG, GIF or WebP, at most 5 MB) of your working folder: the model is shown the picture itself, for example a screenshot you made.",
    input: z.object({ path: z.string() }),
    access: AiToolAccess.Read,
    run: async ({ path }, context) => {
      const workspace = workspaceOf(context);
      const file = workspace.inside(path);
      let size = -1;
      try {
        const found = await stat(file);
        size = found.isFile() ? found.size : -1;
      } catch {
        size = -1;
      }
      if (size < 0) {
        throw new AiToolFailure(AiToolErrorKind.Input, "not_a_file", `[object Object] is not a file`);
      }
      if (holdsSecrets(workspace.insideRoot(file))) {
        throw new AiToolFailure(AiToolErrorKind.Denied, "secret_path", `[object Object] is not readable`);
      }
      if (size > MAX_VIEW_IMAGE_BYTES) {
        throw new AiToolFailure(AiToolErrorKind.Input, "image_too_large", `[object Object] is ${size} bytes; the largest image is ${MAX_VIEW_IMAGE_BYTES} bytes`);
      }
      const data = new Uint8Array(await readFile(file));
      const mediaType = sniffImage(data);
      if (mediaType === null) {
        throw new AiToolFailure(AiToolErrorKind.Input, "not_an_image", `[object Object] is not a PNG, JPEG, GIF or WebP image`);
      }
      return new AiToolFiles(`${workspace.relativePath(file)}: ${mediaType}, ${size} bytes (the image follows)`, [AiFileSchema.parse({ mediaType, source: { kind: "bytes", data } })]);
    },
  });

  serve({
    name: BuiltinTool.WriteFile,
    description:
      "Write a UTF-8 text file in your working folder, creating its folders. Refuses to replace an existing file unless " +
      "`overwrite` is true. Active permissions, explicit rules and safety guards decide approval.",
    input: z.object({ path: z.string(), content: z.string(), overwrite: z.boolean().default(false) }),
    access: AiToolAccess.Delete,
    run: async ({ path, content, overwrite }, context) => {
      gate(context);
      const workspace = workspaceOf(context);
      const file = workspace.inside(path);
      if (!overwrite && (await exists(file))) {
        throw new AiToolFailure(AiToolErrorKind.Input, "exists", `'${path}' exists; pass overwrite=true to replace it`);
      }
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, content, "utf-8");
      return `wrote ${content.length} characters to ${workspace.relativePath(file)}`;
    },
  });

  if (serving.has(BuiltinTool.EditFile)) {
    registerEditFile(runtime, workspaceOf, gate);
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
