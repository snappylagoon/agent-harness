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


export const live = process.env["LIVE"] === "1";
if (live) {
  process.env["AWS_PROFILE"] ??= "root-dev";
  process.env["AWS_REGION"] ??= "eu-west-1";
}

export const APPROVE_TIMEOUT_MS = 120_000;
const POLL_MS = 200;

export type FolderAccess = "ask" | "full";
export type AddedFolder = { readonly path: string; readonly access: FolderAccess };

export type Approver = {
  answer: "approve" | "deny";
  readonly asked: { readonly tool: string; readonly input: Readonly<Record<string, unknown>> }[];
};

export type LiveHostOptions = {
  readonly model?: string;
  readonly folders?: readonly AddedFolder[];
  readonly projects?: string;
  readonly tools?: readonly string[];
  readonly plugins?: readonly Record<string, unknown>[];
};

export type LiveHost = {
  readonly host: IHost;
  readonly caller: AiCaller;
  readonly dir: string;
  readonly base: string;
  readonly approve: Approver;
  dispose(): Promise<void>;
};

export function tempFolder(parent: string, name: string): string {
  const path = join(parent, name);
  mkdirSync(path, { recursive: true });
  return realpathSync(path);
}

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
      }
    },
  };
}

export async function newSession(live: LiveHost): Promise<{ readonly sessionId: string; readonly folder: string }> {
  const sessionId = (await live.host.createSession({ caller: live.caller })).session.id;
  return { sessionId, folder: tempFolder(live.base, sessionId) };
}

export type AskResult = { readonly state: string; readonly answer: string };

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

export type SeenCall = {
  readonly id: string;
  readonly name: string;
  readonly args: Readonly<Record<string, unknown>>;
  readonly state: string;
  readonly started: boolean;
  readonly resulted: boolean;
  readonly errorCode: string | null;
  readonly output: string;
};

const K = AiAgentEventKind;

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
