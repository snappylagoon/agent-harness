import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { homedir } from "node:os";
import { piSessionFile } from "../NativeSession";
import { fileURLToPath } from "node:url";

import type { AiCliEvent } from "@agent-harness/agent/Authoring";
import type { IAiCliBinding } from "@agent-harness/agent/Authoring";
import type { AiHostPlan } from "@agent-harness/agent/Authoring";
import { RUNTIME, cliEnvironment, conversationPrompt, type IAiHarnessServices, type AiAgentContext, type CliReplayLimits, type CliReplayRequest } from "@agent-harness/agent/Authoring";
import type { AiCliLaunch, AiCliRefusal } from "@agent-harness/agent/Authoring";
import { AGHA_MCP_SERVER, BEDROCK_CONVERSE, OLLAMA, AiStopReason, AiUsageSchema } from "@agent-harness/core/Authoring";
import type { AiUsage } from "@agent-harness/core/Authoring";
import { AiReasoningSchema, AiTextSchema, AiToolUseSchema } from "@agent-harness/core/Authoring";
import type { AiContent } from "@agent-harness/core/Authoring";
import type { AiResolvedModel } from "@agent-harness/core/Authoring";
import { AiErrorCode } from "@agent-harness/core/ErrorCodes";


import { CliName, cliRuntime, whichIn } from "../availability/CliRuntime";

const piRuntime = () => cliRuntime(CliName.Pi);

export const NAME = "pi";
export const PI_MINIMUM_VERSION = "0.73.0";
export const OLLAMA_URL = "http://localhost:11434";

export const ADAPTER = fileURLToPath(new URL("./assets/pi_agha_mcp.ts", import.meta.url));

const QUIET: ReadonlySet<string> = new Set([
  "agent_start",
  "turn_start",
  "turn_end",
  "tool_execution_start",
  "tool_execution_update",
  "queue_update",
  "auto_retry_start",
  "auto_retry_end",
  "agent_settled",
  "entry_appended",
]);

const STOP: Readonly<Record<string, AiStopReason>> = {
  stop: AiStopReason.EndTurn,
  toolUse: AiStopReason.ToolUse,
  length: AiStopReason.MaxTokens,
};

const NEEDS: Readonly<Record<string, readonly string[]>> = { grep: ["rg"], find: ["fd", "fdfind"] };

function installed(tool: string, path: string): boolean {
  const names = NEEDS[tool];
  return names === undefined || whichIn(names, path) !== null;
}

type Row = Record<string, unknown>;

function isRow(value: unknown): value is Row {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function rowOf(value: unknown): Row {
  return isRow(value) ? value : {};
}

function text(value: unknown): string {
  return value === undefined || value === null || value === false || value === 0 ? "" : String(value);
}

export class PiBinding implements IAiCliBinding {
  readonly imageInput = "file" as const;
  readonly name = NAME;
  readonly executable = "pi";
  readonly runtime = () => piRuntime();
  readonly minimumVersion = PI_MINIMUM_VERSION;
  readonly versionArgv: readonly string[] = ["--version"];
  readonly versionEnv: Readonly<Record<string, string>> = { PI_OFFLINE: "1", PI_TELEMETRY: "0" };
  readonly callIdKey = "pi/toolCallId";
  readonly codingTools: readonly string[] = ["read", "bash", "edit", "write", "grep", "find", "ls"];
  readonly server: string;

  constructor(server: string = AGHA_MCP_SERVER) {
    this.server = server;
  }

  cliTool(tool: string): string {
    return tool;
  }

  plain(tool: string): string {
    return tool;
  }

  environment(): Record<string, string> {
    return cliEnvironment(null, { names: [...RUNTIME, "PI_CODING_AGENT_DIR", "PI_CODING_AGENT_SESSION_DIR"], source: piRuntime().env });
  }

  prepareSession(options: Record<string, unknown>, env: Record<string, string>, stateDir: string | null, cwd: string): void {
    if (!options.persist) return;
    const sessions = resolve(cwd, stateDir !== null ? join(stateDir, "pi", "sessions")
      : env.PI_CODING_AGENT_SESSION_DIR ?? join(env.PI_CODING_AGENT_DIR ?? join(env.USERPROFILE ?? env.HOME ?? homedir(), ".pi", "agent"), "sessions"));
    if (stateDir !== null) {
      mkdirSync(sessions, { recursive: true });
      options.sessionDir = sessions;
    }
    delete options.resumeFile;
    if (typeof options.resume === "string") {
      const file = piSessionFile(sessions, options.resume, cwd);
      if (file === null) {
        delete options.resume;
        options.replayHistory = true;
        options.replayFromMessageId = null;
        options.resumeNote = "The native Pi session is missing or belongs to another cwd; a new session was started with local history";
      } else options.resumeFile = file;
    }
  }

  argv(_context: AiAgentContext, _step: IAiHarnessServices, options: Readonly<Record<string, unknown>>): string[] {
    const argv = [
      "--mode",
      "json",
      ...(options.persist ? session(options) : ["--no-session"]),
      "--no-extensions",
      "--no-skills",
      "--no-prompt-templates",
      "--no-themes",
      "--no-context-files",
    ];
    if (options.thinking !== undefined && options.thinking !== null) {
      argv.push("--thinking", String(options.thinking));
    }
    return [...argv, "-p"];
  }

  hostArgv(plan: AiHostPlan): string[] {
    const adapter = join(plan.directory, basename(ADAPTER));
    writeFileSync(adapter, readFileSync(ADAPTER, "utf-8"), "utf-8");
    const tools = plan.tools.filter((tool) => installed(tool, piRuntime().env.PATH ?? ""));
    return tools.length > 0 ? ["-e", adapter, "--tools", tools.join(",")] : ["-e", adapter, "--no-tools"];
  }

  hostEnv(plan: AiHostPlan): Record<string, string> {
    return {
      ...this.versionEnv,
      AGHA_URL: plan.url,
      AGHA_TOKEN: plan.token,
      AGHA_ALLOW: plan.allowed.join(","),
      AGHA_CALL_ID_KEY: this.callIdKey,
    };
  }

  route(resolved: AiResolvedModel, scratch: string): AiCliLaunch | AiCliRefusal {
    const provider = resolved.provider;
    const wire = resolved.model.id;
    const connection = provider.connection;
    const env: Record<string, string> = {
      PI_CODING_AGENT_DIR: join(scratch, "pi"),
      PI_OFFLINE: "1",
      PI_TELEMETRY: "0",
    };
    const models: { providers: Record<string, unknown> } = { providers: {} };
    let argv: string[];
    let where: string;
    if (provider.protocol === BEDROCK_CONVERSE) {
      if (!connection.region) {
        return { code: AiErrorCode.CliRouteUnsupported, message: `provider '${provider.id}' has no region` };
      }
      env.AWS_REGION = String(connection.region);
      if (connection.profile) {
        env.AWS_PROFILE = String(connection.profile);
      }
      argv = ["--provider", "amazon-bedrock", "--model", wire];
      if (!resolved.capabilities.input.reasoning.supportsMaxTokens) {
        argv.push("--thinking", "off");
      }
      where = `${provider.id} (${String(connection.region)})`;
    } else if (provider.protocol === OLLAMA) {
      const base = (text(connection.base_url) || OLLAMA_URL).replace(/\/+$/, "");
      models.providers[provider.id] = {
        baseUrl: `${base}/v1`,
        api: "openai-completions",
        apiKey: "ollama",
        compat: { supportsDeveloperRole: false, supportsReasoningEffort: false },
        models: [{ id: wire }],
      };
      argv = ["--provider", provider.id, "--model", wire];
      where = `${provider.id} (${base})`;
    } else {
      return {
        code: AiErrorCode.CliRouteUnsupported,
        message: `${this.name} has no route to a '${provider.protocol}' provider; it has: ${BEDROCK_CONVERSE}, ${OLLAMA}`,
      };
    }
    return {
      env,
      argv,
      files: { "pi/models.json": JSON.stringify(models) },
      description: `${where} ${wire}`,
      modelEndpoint: false,
    };
  }

  replayRequest(_context: AiAgentContext, limits?: CliReplayLimits, options?: Readonly<Record<string, unknown>>): CliReplayRequest | null {
    if (options?.persist && options.resume && options.replayHistory !== true) return null;
    return {
      limits,
      replayFromMessageId: typeof options?.replayFromMessageId === "string" ? options.replayFromMessageId : null,
      ...(options?.replayHistory === true ? { force: true } : {}),
    };
  }

  prompt(context: AiAgentContext, limits?: CliReplayLimits, options?: Readonly<Record<string, unknown>>): string {
    const replay = this.replayRequest(context, limits, options);
    const replayHistory = typeof options?.replayHistory === "boolean" ? options.replayHistory : replay !== null;
    return conversationPrompt(context, limits, {
      replayHistory,
      replayFromMessageId: typeof options?.replayFromMessageId === "string" ? options.replayFromMessageId : replay?.replayFromMessageId ?? null,
    });
  }


  parse(line: string): AiCliEvent[] {
    let row: unknown;
    try {
      row = JSON.parse(line);
    } catch {
      return [{ type: "unrecognised", line, why: "not JSON" }];
    }
    if (!isRow(row) || typeof row.type !== "string") {
      return [{ type: "unrecognised", line, why: "no type" }];
    }
    const kind = row.type;
    if (kind === "session") {
      return [{ type: "init", sessionId: text(row.id) }];
    }
    if (QUIET.has(kind)) {
      return [];
    }
    if (kind === "compaction_start") {
      return [{ type: "runtime", update: { kind: "compacting" } }];
    }
    if (kind === "compaction_end") {
      return [compactionEnd(row)];
    }
    if (kind === "message_start") {
      const message = rowOf(row.message);
      if (message.role !== "assistant") {
        return [];
      }
      return [{ type: "message_start", messageId: messageId(message), model: typeof message.model === "string" ? message.model : null }];
    }
    if (kind === "message_update") {
      return update(rowOf(row.assistantMessageEvent), rowOf(row.message));
    }
    if (kind === "message_end") {
      return messageEnd(rowOf(row.message));
    }
    if (kind === "tool_execution_end") {
      return [
        {
          type: "tool_result",
          toolUseId: text(row.toolCallId),
          output: resultText(rowOf(row.result).content),
          isError: Boolean(row.isError),
        },
      ];
    }
    if (kind === "agent_end") {
      return [result(Array.isArray(row.messages) ? row.messages : [])];
    }
    return [{ type: "unrecognised", line, why: `unknown type '${kind}'` }];
  }
}


function session(options: Readonly<Record<string, unknown>>): string[] {
  const directory = typeof options.sessionDir === "string" ? ["--session-dir", options.sessionDir] : [];
  if (typeof options.resumeFile === "string") return [...directory, "--session", options.resumeFile];
  // Scoped fresh sessions let Pi allocate and report the native id in its session header.
  if (directory.length) return directory;
  const id = options.resume || options.sessionId || options.session_id;
  return id ? ["--session-id", String(id)] : [];
}

function messageId(message: Row): string {
  return `pi-${text(message.timestamp)}`;
}

function update(event: Row, message: Row): AiCliEvent[] {
  switch (event.type) {
    case "text_delta": {
      const index = event.contentIndex;
      return [{ type: "text_delta", text: text(event.delta), ...(typeof index === "number" && Number.isSafeInteger(index) && index >= 0 ? { index } : {}) }];
    }
    case "thinking_delta":
      return [{ type: "reasoning_delta", text: text(event.delta) }];
    case "toolcall_start": {
      const content = Array.isArray(message.content) ? message.content : [];
      const index = event.contentIndex;
      const block = typeof index === "number" && Number.isInteger(index) && index >= 0 && index < content.length ? content[index] : {};
      if (isRow(block) && block.type === "toolCall") {
        return [{ type: "tool_use_start", toolUseId: text(block.id), name: text(block.name) }];
      }
      return [];
    }
    default:
      return [];
  }
}

/** Pi sends no result for an aborted or failed compaction. Its size after is only an estimate, so the next reading measures it. */
function compactionEnd(row: Row): AiCliEvent {
  if (!isRow(row.result)) return { type: "runtime", update: { kind: "compaction_failed" } };
  const before = row.result.tokensBefore;
  return { type: "runtime", update: {
    kind: "compacted",
    before: typeof before === "number" && Number.isSafeInteger(before) && before >= 0 ? before : null,
  } };
}

function messageEnd(message: Row): AiCliEvent[] {
  if (message.role !== "assistant") {
    return [];
  }
  const reason = message.stopReason;
  if (reason === "error" || reason === "aborted") {
    return [{ type: "api_error", message: text(message.errorMessage) || String(reason) }];
  }
  const usage = usageOf(message.usage);
  const events: AiCliEvent[] = [];
  const used = usage === null ? 0 : usage.inputTokens + usage.cacheReadTokens + usage.cacheWriteTokens + usage.outputTokens;
  if (used > 0) events.push({ type: "runtime", update: { kind: "usage", used, window: null } });
  for (const block of Array.isArray(message.content) ? message.content : []) {
    const part = partOf(rowOf(block));
    if (part !== null) {
      events.push({
        type: "block",
        messageId: messageId(message),
        part,
        model: typeof message.model === "string" ? message.model : null,
        usage,
      });
    }
  }
  const cost = Number(rowOf(rowOf(message.usage).cost).total ?? 0);
  const end: AiCliEvent = {
    type: "message_end",
    stopReason: STOP[String(reason)] ?? null,
    usage,
    costUsd: cost ? cost : null,
  };
  return [...events, end, { type: "message_stop" }];
}

function partOf(block: Row): AiContent | null {
  switch (block.type) {
    case "text":
      return block.text ? AiTextSchema.parse({ text: text(block.text) }) : null;
    case "thinking":
      return block.thinking ? AiReasoningSchema.parse({ text: text(block.thinking) }) : null;
    case "toolCall":
      return AiToolUseSchema.parse({ toolUseId: String(block.id), name: String(block.name), input: rowOf(block.arguments) });
    default:
      return null;
  }
}

function usageOf(raw: unknown): AiUsage | null {
  if (!isRow(raw)) {
    return null;
  }
  return AiUsageSchema.parse({
    inputTokens: Number(raw.input ?? 0) || 0,
    outputTokens: Number(raw.output ?? 0) || 0,
    cacheReadTokens: Number(raw.cacheRead ?? 0) || 0,
    cacheWriteTokens: Number(raw.cacheWrite ?? 0) || 0,
  });
}

function result(messages: readonly unknown[]): AiCliEvent {
  const assistants = messages.filter((m): m is Row => isRow(m) && m.role === "assistant");
  const last = assistants[assistants.length - 1] ?? {};
  if (last.stopReason === "error" || last.stopReason === "aborted") {
    return {
      type: "result",
      isError: true,
      kind: "api_error",
      text: text(last.errorMessage) || String(last.stopReason),
      turns: assistants.length,
    };
  }
  const said = (Array.isArray(last.content) ? last.content : [])
    .filter((b): b is Row => isRow(b) && b.type === "text")
    .map((b) => text(b.text))
    .join(" ");
  return { type: "result", isError: false, kind: "completed", text: said, turns: assistants.length };
}

function resultText(content: unknown): string {
  if (typeof content === "string") {
    return content;
  }
  if (Array.isArray(content)) {
    return content
      .filter((b): b is Row => isRow(b) && b.type === "text")
      .map((b) => text(b.text))
      .join("\n");
  }
  return "";
}
