import { basename, dirname, join, relative } from "node:path";

import { AiFileSchema } from "@agent-harness/core";
import type { AgentTerminalPort } from "@agent-harness/core";
import { z } from "zod";

import { systemClock, type IClock } from "@agent-harness/core/Clock";
import { shown } from "@agent-harness/core/Authoring";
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
import type { ProcessListener } from "./Processes";
import { registerTerminalTools } from "./Terminals";
import type { TaskCheckout } from "./Bash";
import { writeGateOf } from "./WriterGate";
import type { WriteRefusal } from "./WriterGate";
import { chooseShell } from "./Shell";
import type { ShellSpec } from "./Shell";
import { toolCallContext } from "./Workspaces";
import type { ToolCallContext, WorkspaceFolders, WorkspaceResolver } from "./Workspaces";

export { holdsSecrets };


export const DEFAULT_HOSTS: readonly string[] = ["api.github.com", "api.open-meteo.com", "date.nager.at", "httpbin.org"];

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

export type BuiltinOptions = {
  clock?: IClock;
  hosts?: Iterable<string>;
  fetch?: typeof fetch;
  maxChars?: number;
  tools?: Iterable<BuiltinTool>;
  searchBudgetMs?: number;
  searchNow?: () => number;
  folders?: WorkspaceFolders;
  shell?: ShellSpec;
  checkouts?: (call: ToolCallContext) => readonly TaskCheckout[];
  writeRefusal?: WriteRefusal;
  spillDir?: string;
  candidates?: CandidateOptions;
  processListener?: ProcessListener;
  candidateView?: CandidateViewOptions;
  terminals?: (call: ToolCallContext) => AgentTerminalPort | null;
};

export class BuiltinRuntime extends LocalRuntime {
  readonly processes: ProcessRegistry;
  readonly candidates: CandidateRegistry;

  constructor(candidateOptions: CandidateOptions = {}, processListener?: ProcessListener) {
    super();
    this.processes = new ProcessRegistry(processListener);
    this.candidates = new CandidateRegistry(this.processes, candidateOptions);
  }

  async aclose(): Promise<void> {
    await this.candidates.closeAll();
    await this.processes.closeAll();
  }
}

export function builtinTools(root: string | WorkspaceResolver, options: BuiltinOptions = {}): BuiltinRuntime {
  const clock = options.clock ?? systemClock;
  const maxChars = options.maxChars ?? 20_000;
  const doFetch = options.fetch ?? fetch;
  const serving = new Set<BuiltinTool>(options.tools ?? DEFAULT_BUILTIN_TOOLS);
  let found: ShellSpec | undefined;
  const shellOf = (): ShellSpec => options.shell ?? (found ??= chooseShell());
  const fixed = typeof root === "string" ? new Workspace(root, false) : null;
  const added = (call: ToolCallContext): readonly string[] => (options.folders?.(call) ?? []).map((folder) => folder.path);
  const workspaceOf = (context: AiToolContext): Workspace => {
    const call = toolCallContext(context.conversationId, context.caller);
    return fixed === null ? new Workspace((root as WorkspaceResolver)(call), true, added(call)) : new Workspace(fixed.root, false, added(call));
  };
  const gate = writeGateOf(options.writeRefusal);
  const allowed = [...(options.hosts ?? DEFAULT_HOSTS)].map((host) => host.toLowerCase());
  const runtime = new BuiltinRuntime(options.candidates, options.processListener);
  const serve = <S extends z.ZodObject>(declaration: AiToolOptions<S>): void => {
    if (serving.has(declaration.name as BuiltinTool)) {
      runtime.tool(declaration);
    }
  };

  if (serving.has(BuiltinTool.Bash)) {
    registerBash(runtime, workspaceOf, BuiltinTool.Bash, { shell: shellOf(), gate, ...(options.checkouts === undefined ? {} : { checkouts: options.checkouts }), ...(options.spillDir === undefined ? {} : { spillDir: options.spillDir }) });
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
    registerProcessTools(runtime, workspaceOf, runtime.processes, { shell: shellOf(), gate, ...(options.checkouts === undefined ? {} : { checkouts: options.checkouts }) }, serving);
  }
  if (CANDIDATE_TOOLS.some((name) => serving.has(name))) {
    registerCandidateTools(runtime, workspaceOf, runtime.candidates, { shell: shellOf(), ...(options.checkouts === undefined ? {} : { checkouts: options.checkouts }), ...(options.candidateView === undefined ? {} : { view: options.candidateView }) }, serving);
  }
  const terminals = options.terminals;
  if (terminals !== undefined && TERMINAL_TOOLS.some((name) => serving.has(name))) {
    registerTerminalTools(runtime, (context) => terminals(toolCallContext(context.conversationId, context.caller)), serving);
  }
  if (serving.has(BuiltinTool.LogRead)) {
    registerLogRead(runtime, workspaceOf, runtime.processes);
  }
  registerFileSearch(runtime, workspaceOf, { ...(options.searchBudgetMs === undefined ? {} : { budgetMs: options.searchBudgetMs }), ...(options.searchNow === undefined ? {} : { now: options.searchNow }) }, serving);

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
