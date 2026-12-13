import { answerAsk, pendingAsks } from "../support/Asks";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { HARNESS_NAME } from "@agent-harness/core/Identity";
import { AiAgentEventKind } from "@agent-harness/agent/events/Kinds";
import { aiAgentResponseOutputText } from "@agent-harness/agent/Response";
import { AiCallerSchema } from "@agent-harness/core/Caller";
import type { AiCaller } from "@agent-harness/core/Caller";
import { createHost } from "@agent-harness/host";
import type { IHost } from "@agent-harness/host";
import { MemoryFileStore } from "@agent-harness/sessions/FileStores";

import { quietChat } from "../../host/QuietChat";
import { BEDROCK_MODELS } from "../support/Settings";
import type { JournalLine } from "../support/JournalVerifier";

/**
 * The shared shell of the live golden tests of files (G10 to G13): an isolated in-process host on Bedrock, its own temp folder
 * (libSQL file, traces, working folders), and a person who answers the approvals. Nothing here is global: the working-folder base and
 * the list of added folders are host options, so `AGENT_HARNESS_WORKSPACES_DIR` is never touched and the tests run in parallel.
 */

/** Same gate as `tests/bdd/Live.bdd.test.ts`: off by default, it spends tokens and needs `aws sso login --profile root-dev`. */
export const live = process.env["LIVE"] === "1";
if (live) {
  process.env["AWS_PROFILE"] ??= "root-dev";
  process.env["AWS_REGION"] ??= "eu-west-1";
}

export const APPROVE_TIMEOUT_MS = 120_000;
const POLL_MS = 200;

export type FolderAccess = "ask" | "full";
export type AddedFolder = { readonly path: string; readonly access: FolderAccess };

/** What the person does with an ask: the test answers for them, and records every ask. */
export type Approver = {
  answer: "approve" | "deny";
  readonly asked: { readonly tool: string; readonly input: Readonly<Record<string, unknown>> }[];
};

export type LiveHostOptions = {
  /** A model address; default Haiku 4.5 on Bedrock. */
  readonly model?: string;
  /** Folders given to the file tools besides the session's own (written to the host's list before it starts). */
  readonly folders?: readonly AddedFolder[];
  /** The projects base (a host option, never the environment variable): the projects the host makes live under it. Omit for a host with none. */
  readonly projects?: string;
  /** The built-in tools to serve (the `tools` option of the builtin row); default: the row's own default, `bash`. */
  readonly tools?: readonly string[];
  /** Plugin rows added after the standard ones. */
  readonly plugins?: readonly Record<string, unknown>[];
};

export type LiveHost = {
  readonly host: IHost;
  readonly caller: AiCaller;
  /** The host's temp folder: removed by `dispose`. */
  readonly dir: string;
  /** The base of the sessions' working folders: `<base>/<session id>`. */
  readonly base: string;
  readonly approve: Approver;
  dispose(): Promise<void>;
};

/** A temp folder of the test, real path (links followed), made now. */
export function tempFolder(parent: string, name: string): string {
  const path = join(parent, name);
  mkdirSync(path, { recursive: true });
  return realpathSync(path);
}

/** The host, on Bedrock, in its own temp folder. The caller must `dispose` it (the temp folder goes with it). */
export async function openLiveHost(options: LiveHostOptions = {}): Promise<LiveHost> {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), `${HARNESS_NAME}-golden-files-`)));
  const base = tempFolder(dir, "workspaces");
  const foldersFile = join(dir, "folders.json");
  writeFileSync(foldersFile, JSON.stringify({ folders: options.folders ?? [] }), "utf8");
  const host = await createHost({
    plugins: [
      { id: "clock", module: "@agent-harness/plugin-clock/System" },
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${dir.replaceAll("\\", "/")}/golden.db` } },
      { id: "models", module: "@agent-harness/plugin-models/Catalogue" },
      { id: "bedrock", module: "@agent-harness/plugin-providers/Bedrock" },
      { id: "own", module: "@agent-harness/plugin-harnesses/AgentHarness" },
      { id: "router", module: "@agent-harness/plugin-harnesses/Router" },
      { id: "builtin", module: "@agent-harness/plugin-tools/Builtin", ...(options.tools === undefined ? {} : { options: { tools: options.tools } }) },
      { id: "file-tools", module: "@agent-harness/plugin-tools/Files" },
      ...(options.plugins ?? []),
    ] as never,
    agent: { model: options.model ?? BEDROCK_MODELS.Haiku45 },
    polling: { heartbeatSeconds: 5 },
    files: new MemoryFileStore(),
    extractors: true,
    embedding: "none",
    trace: { directory: join(dir, "traces"), flushSeconds: 0.05 },
    workspaces: base,
    workspaceFolders: foldersFile,
    ...(options.projects === undefined ? {} : { projects: options.projects }),
    loops: { embedding: false, files: false, recovery: false },
  } as never);
  await quietChat(host);
  return {
    host,
    caller: AiCallerSchema.parse({ id: "ann" }),
    dir,
    base,
    approve: { answer: "approve", asked: [] },
    dispose: async () => {
      await host.dispose();
      try {
        rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      } catch {
        // a file the OS still holds is a temp file: left for it
      }
    },
  };
}

/** A new session, and its working folder made (the tools make it on first use; a test seeds files in it first). */
export async function newSession(live: LiveHost): Promise<{ readonly sessionId: string; readonly folder: string }> {
  const sessionId = (await live.host.createSession({ caller: live.caller })).session.id;
  return { sessionId, folder: tempFolder(live.base, sessionId) };
}

export type AskResult = { readonly state: string; readonly answer: string };

/**
 * One message, and the asks of the turn answered as `live.approve.answer` says, until the turn ends. Bounded: a turn that holds longer than
 * `timeoutMs` (an ask nobody answered, a model that hangs) fails with `STALE: askAndWait`, and the turn is cancelled.
 */
export async function askAndWait(live: LiveHost, sessionId: string, message: string, timeoutMs = APPROVE_TIMEOUT_MS): Promise<AskResult> {
  const { host, caller } = live;
  let settled = false;
  const turn = host.generate({ caller, sessionId, message } as never).finally(() => void (settled = true));
  const answered = new Set<string>();
  const started = Date.now();
  while (!settled) {
    if (Date.now() - started > timeoutMs) {
      void turn.catch(() => undefined);
      throw new Error(`STALE: askAndWait: the turn did not end in ${timeoutMs} ms`);
    }
    for (const ask of await pendingAsks(host, caller, sessionId)) {
      if (answered.has(ask.askId)) {
        continue;
      }
      answered.add(ask.askId);
      live.approve.asked.push({ tool: ask.tool, input: ask.input });
      await answerAsk(host, caller, sessionId, ask, { approved: live.approve.answer === "approve", reason: "golden test" });
    }
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
  const out = await turn;
  return { state: String(out.turn.state), answer: aiAgentResponseOutputText(out.response) };
}

/** One tool call of a turn, as the trace saw it. */
export type SeenCall = {
  readonly id: string;
  readonly name: string;
  readonly args: Readonly<Record<string, unknown>>;
  /** The state of the last event of the call: `succeeded`, `failed`, `denied` ... */
  readonly state: string;
  readonly started: boolean;
  readonly resulted: boolean;
  /** The error code of a failed or denied call. */
  readonly errorCode: string | null;
  readonly output: string;
};

const K = AiAgentEventKind;

/** The calls of trace lines, in order of first sight: pure, so it is tested without a model. */
export function toolCallsOf(lines: readonly JournalLine[]): SeenCall[] {
  const calls = new Map<string, SeenCall>();
  for (const line of lines) {
    const kind = String(line.e["kind"]);
    if (kind !== K.ToolStarted && kind !== K.ToolResult) {
      continue;
    }
    const call = (line.e["call"] ?? {}) as { toolUseId?: string; name?: string; input?: Record<string, unknown>; state?: string; error?: { code?: string } | null; result?: unknown };
    const id = String(call.toolUseId ?? "");
    const before = calls.get(id);
    calls.set(id, {
      id,
      name: String(call.name ?? before?.name ?? ""),
      args: call.input ?? before?.args ?? {},
      state: String(call.state ?? before?.state ?? ""),
      started: before?.started === true || kind === K.ToolStarted,
      resulted: before?.resulted === true || kind === K.ToolResult,
      errorCode: call.error?.code ?? before?.errorCode ?? null,
      output: call.result === undefined || call.result === null ? (before?.output ?? "") : JSON.stringify(call.result),
    });
  }
  return [...calls.values()];
}

/** Every tool call of the session, read from the stored trace of its turns (no deltas). */
export async function toolCalls(live: LiveHost, sessionId: string): Promise<SeenCall[]> {
  const { host, caller } = live;
  const lines: JournalLine[] = [];
  for (const turn of (await host.listTurns({ caller, sessionId })).items) {
    for await (const line of host.streamTurnTrace({ caller, sessionId, turnId: turn.id, includeDeltas: false })) {
      lines.push({ c: String(line.c), e: line.e });
    }
  }
  return toolCallsOf(lines);
}
