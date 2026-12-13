import { readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";

import type { AiCliEvent } from "@agent-harness/agent/harness/cli/Events";
import type { IAiCliBinding } from "@agent-harness/agent/harness/cli/Harness";
import type { AiHostPlan } from "@agent-harness/agent/harness/cli/Host";
import { conversationPrompt } from "@agent-harness/agent/harness/cli/Prompt";
import type { AiCliLaunch, AiCliRefusal } from "@agent-harness/agent/harness/cli/Route";
import type { IAiHarnessServices } from "@agent-harness/agent/harness/Services";
import type { AiAgentContext } from "@agent-harness/agent/records/Context";
import { BEDROCK_CONVERSE, OLLAMA } from "@agent-harness/core/bindings/index";
import { AiStopReason, AiUsageSchema } from "@agent-harness/core/generation/Result";
import type { AiUsage } from "@agent-harness/core/generation/Result";
import { AiReasoningSchema, AiTextSchema, AiToolUseSchema } from "@agent-harness/core/Messages";
import type { AiContent } from "@agent-harness/core/Messages";
import type { AiResolvedModel } from "@agent-harness/core/models/Catalogue";
import { AiErrorCode } from "@agent-harness/core/ErrorCodes";

/**
 * The Pi binding: `pi --mode json`, from the runs recorded for 0.73 and 1.3.0 (the coding image's: the same events, with
 * more fields, and `agent_settled` / `entry_appended`).
 *
 * Pi (`@mariozechner/pi-coding-agent`) keeps its core small, and has **no MCP and no permission prompts**: it ran `bash`
 * unattended in every recording. So what the other bindings get from the CLI, we give it with an extension:
 *
 * - **our tools and our approvals** reach it through `assets/pi_atlas_mcp.ts`, a static extension that makes Pi an MCP
 *   client of the endpoint the host already serves: it registers the tools the endpoint lists, calls them with Pi's own
 *   tool-call id, and blocks, before it runs, any tool the person did not approve (and any tool at all when the endpoint
 *   cannot be asked). It installs its gate before it does anything that can fail, and fails closed. The endpoint's URL and
 *   token are in the process environment, never in a file or an argument.
 * - **its model** is a route (`route()`): Pi's own Bedrock provider with the AWS credential chain, or a `models.json`
 *   written into the turn's scratch directory for Ollama. Pi's state directory (`PI_CODING_AGENT_DIR`) is the scratch one,
 *   so the person's own `~/.pi` is never read.
 *
 * What it taught us:
 *
 * - The stream has no CLI version (its `version` is the session format's), so the harness asks `pi --version` once, and
 *   it prints it on stderr.
 * - It exits 0 on a failed run: read the last `agent_end`, not the code (Pi repeats `agent_end` for every automatic retry).
 * - It names its own tools in lower case, and runs `grep` and `find` through `rg` and `fd` (offered only when installed:
 *   it would otherwise download them into its own directory, which a harness must not let it do).
 * - It cannot ask Claude for adaptive thinking: `route()` turns thinking off for a model with no reasoning budget.
 * - `--skill` loads a skill even with `--no-skills`, which keeps the person's own out; `--no-context-files` keeps
 *   `AGENTS.md`/`CLAUDE.md` out (a coding turn's repository instructions come from the host).
 * - A kept session (`persist`) drops `--no-session` and opens `--session-id` (`resume` or `sessionId`).
 *
 * The process is started by the harness with `Bun.spawn` and an argument array: nothing of the conversation is in a shell
 * string (the prompt goes in on stdin).
 */

export const NAME = "pi";
// The versions whose output this was written from.
export const RECORDED_AGAINST: readonly string[] = ["0.73.", "1.3."];
export const OLLAMA_URL = "http://localhost:11434";

/** The extension file, copied byte for byte from the Python package (`assets/pi_atlas_mcp.ts`). */
export const ADAPTER = fileURLToPath(new URL("./assets/pi_atlas_mcp.ts", import.meta.url));

// Events that carry nothing a harness reports: their facts are in the messages and tool events around them.
const QUIET: ReadonlySet<string> = new Set([
  "agent_start",
  "turn_start",
  "turn_end",
  "tool_execution_start",
  "tool_execution_update",
  "queue_update",
  "compaction_start",
  "compaction_end",
  "auto_retry_start",
  "auto_retry_end",
  // 1.3: after the last `agent_end`, retries done.
  "agent_settled",
  // 1.3: a session entry written (a retry's context edit), which `--no-session` keeps nowhere.
  "entry_appended",
]);

// Pi's `length` is the output cap; it reports no stop of its own for a full context window, so none is guessed.
const STOP: Readonly<Record<string, AiStopReason>> = {
  stop: AiStopReason.EndTurn,
  toolUse: AiStopReason.ToolUse,
  length: AiStopReason.MaxTokens,
};

// Pi's `grep` and `find` run ripgrep and fd. It looks for them on the PATH and then downloads them into its own directory,
// which a harness must not let it do (it runs offline, and its directory is the turn's): so without them on the PATH the
// tools are not offered, rather than offered and failing.
const NEEDS: Readonly<Record<string, readonly string[]>> = { grep: ["rg"], find: ["fd", "fdfind"] };

function installed(tool: string): boolean {
  const names = NEEDS[tool];
  return names === undefined || names.some((name) => Bun.which(name) !== null);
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
  readonly name = NAME;
  readonly executable = "pi";
  readonly recordedAgainst = RECORDED_AGAINST;
  readonly versionArgv: readonly string[] = ["--version"];
  /** No update check or telemetry on startup. */
  readonly versionEnv: Readonly<Record<string, string>> = { PI_OFFLINE: "1", PI_TELEMETRY: "0" };
  /** The `_meta` field our adapter tags each call it makes with. */
  readonly callIdKey = "pi/toolCallId";
  /** A coding turn's built-ins, each running unasked. */
  readonly codingTools: readonly string[] = ["read", "bash", "edit", "write", "grep", "find", "ls"];
  /** Pi lists its `--skill`s and reads one with `read`; with it, our `skills` tool is not served. */
  readonly skillsBuiltin = "read";
  readonly server: string;

  constructor(server: string = "atlas") {
    this.server = server;
  }

  /** Pi's tools are ours under our names: the adapter registers `lookup`, not `mcp__atlas__lookup`. */
  cliTool(tool: string): string {
    return tool;
  }

  plain(tool: string): string {
    return tool;
  }

  /**
   * The arguments before the channel: headless JSON events, no session (unless `persist`: then the session `sessionId`
   * or `resume` in Pi's state directory, made or taken up), and nothing of the person's own (no extensions, skills,
   * prompt templates, themes or context files). The prompt is on stdin.
   */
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

  /** The channel: our adapter extension, loaded from the turn's directory, and the one list of tools Pi may use. */
  hostArgv(plan: AiHostPlan): string[] {
    const adapter = join(plan.directory, basename(ADAPTER));
    writeFileSync(adapter, readFileSync(ADAPTER, "utf-8"), "utf-8");
    const tools = plan.tools.filter(installed);
    return tools.length > 0 ? ["-e", adapter, "--tools", tools.join(",")] : ["-e", adapter, "--no-tools"];
  }

  /** Where our endpoint is, the token, what runs without asking, and the field that tags a call with Pi's id. */
  hostEnv(plan: AiHostPlan): Record<string, string> {
    return {
      ...this.versionEnv,
      ATLAS_URL: plan.url,
      ATLAS_TOKEN: plan.token,
      ATLAS_ALLOW: plan.allowed.join(","),
      ATLAS_CALL_ID_KEY: this.callIdKey,
    };
  }

  /** The launch for a model: Pi's state in `scratch`, and one route: Bedrock natively, or Ollama by `models.json`. */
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
        // Pi asks Claude for thinking with a token budget (`thinking.type.enabled`), which a model that thinks adaptively
        // (Sonnet 5.5) refuses; Pi cannot ask for adaptive thinking, so it is asked for none.
        argv.push("--thinking", "off");
      }
      where = `${provider.id} (${String(connection.region)})`;
    } else if (provider.protocol === OLLAMA) {
      const base = (text(connection.base_url) || OLLAMA_URL).replace(/\/+$/, "");
      models.providers[provider.id] = {
        baseUrl: `${base}/v1`,
        api: "openai-completions",
        // Required by Pi and ignored by Ollama.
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

  skillsHome(scratch: string): string {
    return join(scratch, "pi-skills");
  }

  /** Each skill loaded by path: `--skill` loads one even with `--no-skills`, which keeps the person's own out. */
  skillsArgv(directories: readonly string[]): string[] {
    return directories.flatMap((directory) => ["--skill", directory]);
  }

  prompt(context: AiAgentContext): string | null {
    return conversationPrompt(context);
  }

  // ── the stream ─────────────────────────────────────────────────────────────

  /** The events one line of `pi --mode json` carries. */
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
      // Its `version` is the session format's, not Pi's.
      return [{ type: "init", sessionId: text(row.id) }];
    }
    if (QUIET.has(kind)) {
      return [];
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

// ── small readers ──────────────────────────────────────────────────────────────

/** A session kept in Pi's state directory (the turn's state, on a route): `--session-id` opens it, or makes it. */
function session(options: Readonly<Record<string, unknown>>): string[] {
  const id = options.resume || options.sessionId || options.session_id;
  return id ? ["--session-id", String(id)] : [];
}

/** Pi's messages have no id; the millisecond a message was made is the same on its start and its end. */
function messageId(message: Row): string {
  return `pi-${text(message.timestamp)}`;
}

function update(event: Row, message: Row): AiCliEvent[] {
  switch (event.type) {
    case "text_delta":
      return [{ type: "text_delta", text: text(event.delta) }];
    case "thinking_delta":
      return [{ type: "reasoning_delta", text: text(event.delta) }];
    case "toolcall_start": {
      // The partial message holds the call at `contentIndex`: its id and name, no input yet.
      const content = Array.isArray(message.content) ? message.content : [];
      const index = event.contentIndex;
      const block = typeof index === "number" && Number.isInteger(index) && index >= 0 && index < content.length ? content[index] : {};
      if (isRow(block) && block.type === "toolCall") {
        return [{ type: "tool_use_start", toolUseId: text(block.id), name: text(block.name) }];
      }
      return [];
    }
    default:
      // Other starts and ends, and the pieces of a tool call's input: the finished message carries them.
      return [];
  }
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
      // Pi's `thinkingSignature` is the provider's own, opaque and of no use to our model: only the words are kept.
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

/** The end of a run. Pi repeats `agent_end` for every automatic retry, so the last one is the one that counts. */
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
