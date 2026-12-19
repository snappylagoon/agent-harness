import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import type { IAiCliBinding } from "@agent-harness/agent/harness/cli/Harness";
import type { AiCliEvent } from "@agent-harness/agent/harness/cli/Events";
import type { AiHostPlan } from "@agent-harness/agent/harness/cli/Host";
import { AiPermissionMode, AiShellProfile, AiToolAccess, aiPermissionSettingsEffectiveMode, conversationPrompt, type IAiHarnessServices, type AiAgentContext } from "@agent-harness/agent";
import type { AiCliLaunch, AiCliRefusal, IAiCliModelEndpoint } from "@agent-harness/agent/harness/cli/Route";
import { BEDROCK_CONVERSE, OLLAMA, type IAiGenerator, AiStopReason, AiUsageSchema } from "@agent-harness/core";
import type { AiUsage } from "@agent-harness/core/generation/Result";
import { AiReasoningSchema, AiTextSchema, AiToolUseSchema } from "@agent-harness/core/Messages";
import type { AiContent } from "@agent-harness/core/Messages";
import type { AiResolvedModel } from "@agent-harness/core/models/Catalogue";
import { startModelGateway } from "../model-gateway";
import { AGHA_MCP_SERVER, mcpToolName, ownMcpTool } from "@agent-harness/core/McpNames";
import { AiErrorCode } from "@agent-harness/core/ErrorCodes";

/**
 * The Claude Code binding: how to start `claude` headless, and how to read what it prints.
 *
 * Recorded against `claude` 2.1.263 (the 2.1.x series): `claude -p --output-format stream-json --verbose
 * --include-partial-messages` prints one JSON object per line, of the types `system`, `stream_event`, `assistant`,
 * `user`, `rate_limit_event` and `result`. The parser is pure: a line in, events out.
 *
 * What this binding taught us (from the Python `harnesses/CLAUDE.md`):
 *
 * - Claude Code reports its version in the stream (`system/init`) and is told about our endpoint by a file
 *   (`--mcp-config`) and a permission prompt tool; every MCP call carries `_meta["claudecode/toolUseId"]`. Our tools are
 *   `mcp__agha__<tool>`. The turn is one CLI process, so the budget is given to it: `--max-turns` from `maxSteps` (left
 *   out when none: no limit) and `--max-budget-usd` from what is left of `maxCostUsd`. Its own stops come back as
 *   `max_turns` / `budget` (`error_max_turns`, `error_max_budget_usd`).
 * - On a model that is not Anthropic's, Claude Code speaks only Anthropic's Messages API. On Bedrock it sends Anthropic's
 *   own request body, which a partner model refuses (`400 Request metadata contains a value that violates the regular
 *   expression`). So for any other Bedrock model `route()` sets `modelEndpoint`, and the harness asks `startModelEndpoint` for a local
 *   endpoint before the process starts and stops it after. An Anthropic model keeps Claude Code's own Bedrock route.
 * - **No repository configuration reaches the CLI**: `--setting-sources user` keeps the working folder's
 *   `.claude/settings*.json` out, and with it the repository's `CLAUDE.md`, skills, hooks and MCP servers. Do not relax
 *   the flags to get them.
 * - Claude Code runs a command it reads as read-only (a plain `echo`) without asking, so the approval route never sees
 *   it: with command rules this binding adds a PreToolUse hook on `Bash` (`--settings`, `tools/CommandsHook.ts`, the same
 *   matcher; exit 2 blocks, failing closed) that runs before that judgement.
 * - A kept session (`persist`) drops `--no-session-persistence` and passes `sessionId` / `resume` from the options.
 *   Claude needs a UUID; the transcript also needs the same absolute cwd on resume.
 *
 * Option keys are camelCase (`maxTurns`, `sessionId`); `tools`, `allowed`, `persist`, `resume` and `model` are as before.
 * The process is started with `Bun.spawn` by the harness, which passes arguments as an array: nothing of the
 * conversation is ever in a shell string (the prompt goes in on stdin).
 */

export const NAME = "claude_code";
// The versions whose output this was written from.
export const RECORDED_AGAINST: readonly string[] = ["2.1."];

const NOISE_SYSTEM: ReadonlySet<string> = new Set(["hook_started", "hook_response", "status", "thinking_tokens"]);
const RESULT_KINDS: Readonly<Record<string, string>> = {
  error_max_turns: "max_turns",
  error_max_budget_usd: "budget",
};
const STOP_REASONS: ReadonlySet<string> = new Set(Object.values(AiStopReason));

export const OLLAMA_URL = "http://localhost:11434";

// The hook is the matcher of `tools/CommandsHook.ts`, run by the interpreter that runs us (bun).
const COMMANDS_HOOK = fileURLToPath(new URL("../../tools/CommandsHook.ts", import.meta.url));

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

/** Whether a Bedrock model id is one of Anthropic's, which Claude Code's own Bedrock route can call. */
function anthropic(wire: string): boolean {
  return wire.includes("claude") || wire.includes("anthropic");
}

/** A path as a double-quoted word of the hook's command line (Claude Code runs a hook through a shell). */
function quoted(path: string): string {
  return `"${path.replaceAll("\\", "/").replaceAll('"', "")}"`;
}

/**
 * The turn's command rules as a PreToolUse hook on `Bash`, in a settings file in the turn's own directory: Claude Code
 * runs a command it reads as read-only without asking (so the host's approval route never sees it), and its hooks run
 * before that, for every call. The hook is agent-kit's own matcher (`tools/CommandsHook.ts`), in this interpreter.
 */
function commandRulesSettings(plan: AiHostPlan): string {
  const rules = join(plan.directory, "command-rules.json");
  writeFileSync(rules, JSON.stringify([...plan.commandRules]), "utf-8");
  const hook = `${quoted(process.execPath)} ${quoted(COMMANDS_HOOK)} ${quoted(rules)}`;
  const settings = join(plan.directory, "command-rules-settings.json");
  writeFileSync(
    settings,
    JSON.stringify({ hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: hook }] }] } }),
    "utf-8",
  );
  return settings;
}

/** The model gateway as Claude Code is told of it. */
class ModelEndpoint implements IAiCliModelEndpoint {
  constructor(
    readonly env: Readonly<Record<string, string>>,
    private readonly served: { stop(): Promise<void> },
  ) {}

  async stop(): Promise<void> {
    await this.served.stop();
  }
}

/** Translate our permission mode to Claude Code's `--permission-mode` flag. Read-only agents stay in `default`. */
export function claudePermissionMode(mode: AiPermissionMode, readOnly = false): string {
  if (readOnly) return "default";
  if (mode === AiPermissionMode.Bypass || mode === AiPermissionMode.Autonomous) return "bypassPermissions";
  if (mode === AiPermissionMode.Auto) return "acceptEdits";
  return "default";
}

export class ClaudeCodeBinding implements IAiCliBinding {
  readonly name = NAME;
  readonly executable = "claude";
  readonly recordedAgainst = RECORDED_AGAINST;
  /** The `_meta` field Claude Code tags each MCP call with. */
  readonly callIdKey = "claudecode/toolUseId";
  /**
   * The built-ins a coding turn has, each running unasked: no web, no subagents. `Skill` loads the agent's skills from
   * the skills home (`skillsHome`): without it the CLI has them written and cannot open them.
   */
  readonly codingTools: readonly string[] = ["Bash", "Read", "Edit", "Write", "Glob", "Grep", "NotebookEdit", "TodoWrite", "Skill"];
  /** The built-in that loads a skill; with it, our `skills` tool is not served too. */
  readonly skillsBuiltin = "Skill";
  /** The stream says its version (`system/init`). */
  readonly versionArgv = null;
  readonly versionEnv: Readonly<Record<string, string>> = {};
  /** What the CLI calls our MCP server: its tools are `mcp__<server>__<tool>`. */
  readonly server: string;

  constructor(server: string = AGHA_MCP_SERVER) {
    this.server = server;
  }

  /** What the CLI calls one of our tools. */
  cliTool(tool: string): string {
    return mcpToolName(this.server, tool);
  }

  /** Our name for a tool the CLI called: ours without the prefix, the CLI's own as they are. */
  plain(tool: string): string {
    return ownMcpTool(this.server, tool) ?? tool;
  }

  /**
   * The arguments after `claude`: headless, streaming JSON with partial messages, one process per turn that leaves no
   * session behind (unless `persist`: then it keeps its session under `sessionId`, or takes up `resume`), no MCP servers
   * but ours, and only the built-in tools `options` names (none by default). The prompt is not here: it goes in on
   * stdin, so nothing of the conversation is in an argument.
   */
  argv(context: AiAgentContext, step: IAiHarnessServices, options: Readonly<Record<string, unknown>>): string[] {
    const tools = Array.isArray(options.tools) ? options.tools.map(String) : [];
    const mode = step.permissions ? aiPermissionSettingsEffectiveMode(step.permissions) : AiPermissionMode.Manual;
    const readOnly = step.toolAccess === AiToolAccess.Read || step.permissions?.shellProfile === AiShellProfile.ReadOnly;
    const argv = [
      "-p",
      "--output-format",
      "stream-json",
      "--verbose",
      "--include-partial-messages",
      ...(options.persist ? session(options) : ["--no-session-persistence"]),
      "--strict-mcp-config",
      "--permission-mode",
      // Explicit, never left to the CLI: matches the session's permission mode.
      claudePermissionMode(mode, readOnly),
      "--setting-sources",
      // Never the working folder's `.claude/settings*.json` (a repository must not pre-allow its own writes). `user` is
      // the scratch config dir on a route; on the ambient login it is the person's own settings (an empty value means
      // "all sources", so it cannot be used to load none).
      "user",
      "--tools",
      tools.join(","),
    ];
    const turns = options.maxTurns !== undefined ? options.maxTurns : context.budget.maxSteps;
    if (turns !== null && turns !== undefined) {
      // None: the budget has no step limit, and the CLI none of its own.
      argv.push("--max-turns", String(turns));
    }
    const limit = context.budget.maxCostUsd;
    if (limit !== null && limit !== undefined) {
      // The turn is one CLI process: it keeps to the cost itself.
      const spent = Number(context.turn.spend.costUsd ?? 0);
      const left = Math.max(0, Number(limit) - spent);
      argv.push("--max-budget-usd", left.toFixed(2));
    }
    if (options.model !== undefined && options.model !== null) {
      argv.push("--model", String(options.model));
    }
    return argv;
  }

  /**
   * The launch for a model: its own state in `scratch`, and the one route the model's provider is, with the model given
   * to every slot the CLI has (its small background model too), so nothing runs on a model nobody chose.
   *
   * An Anthropic model on Bedrock is Claude Code's own Bedrock route. Any other Bedrock model cannot be: Claude Code
   * sends Anthropic's request body, which a partner model refuses, so it reaches the model through the local Messages
   * endpoint (`startModelEndpoint`), which calls it through the agent's client.
   */
  route(resolved: AiResolvedModel, scratch: string): AiCliLaunch | AiCliRefusal {
    const provider = resolved.provider;
    const wire = resolved.model.id;
    const connection = provider.connection;
    const env: Record<string, string> = {
      CLAUDE_CONFIG_DIR: join(scratch, "claude"),
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    };
    let modelEndpoint = false;
    let where: string;
    if (provider.protocol === BEDROCK_CONVERSE && !anthropic(wire)) {
      modelEndpoint = true;
      where = `${provider.id} (${text(connection.region) || "?"}) through the model gateway`;
    } else if (provider.protocol === BEDROCK_CONVERSE) {
      if (!connection.region) {
        return { code: AiErrorCode.CliRouteUnsupported, message: `provider '${provider.id}' has no region` };
      }
      env.CLAUDE_CODE_USE_BEDROCK = "1";
      env.AWS_REGION = String(connection.region);
      if (connection.profile) {
        env.AWS_PROFILE = String(connection.profile);
      }
      where = `${provider.id} (${String(connection.region)})`;
    } else if (provider.protocol === OLLAMA) {
      const base = (text(connection.base_url) || OLLAMA_URL).replace(/\/+$/, "");
      env.ANTHROPIC_BASE_URL = base;
      env.ANTHROPIC_AUTH_TOKEN = "ollama";
      env.ANTHROPIC_API_KEY = "";
      where = `${provider.id} (${base})`;
    } else {
      return {
        code: AiErrorCode.CliRouteUnsupported,
        message: `${this.name} has no route to a '${provider.protocol}' provider; it has: ${BEDROCK_CONVERSE}, ${OLLAMA}`,
      };
    }
    env.ANTHROPIC_MODEL = wire;
    env.ANTHROPIC_SMALL_FAST_MODEL = wire;
    for (const slot of ["OPUS", "SONNET", "HAIKU"]) {
      env[`ANTHROPIC_DEFAULT_${slot}_MODEL`] = wire;
    }
    return { env, argv: ["--model", wire], files: {}, description: `${where} ${wire}`, modelEndpoint };
  }

  /**
   * The model gateway for a route that needs one (its `anthropic` codec): Claude Code is told where it is and the token to send, and no API
   * key, so it never asks for a login.
   */
  async startModelEndpoint(generator: IAiGenerator, address: string): Promise<IAiCliModelEndpoint> {
    const served = await startModelGateway(generator, address);
    const env = { ANTHROPIC_BASE_URL: served.url, ANTHROPIC_AUTH_TOKEN: served.token, ANTHROPIC_API_KEY: "" };
    return new ModelEndpoint(env, served);
  }

  /**
   * The channel: where our endpoint is (a file, since it holds the token), what may run without asking, and the tool the
   * CLI asks before it runs any other: its `--permission-prompt-tool`.
   */
  hostArgv(plan: AiHostPlan): string[] {
    const argv = ["--mcp-config", plan.config];
    if (plan.approvalTool !== null) {
      argv.push("--permission-prompt-tool", plan.approvalTool);
    }
    if (plan.allowed.length > 0) {
      argv.push("--allowedTools", plan.allowed.join(","));
    }
    if (plan.commandRules.length > 0) {
      argv.push("--settings", commandRulesSettings(plan));
    }
    return argv;
  }

  /**
   * The user skills of the CLI's own config directory (`CLAUDE_CONFIG_DIR` on a route): `--setting-sources user` loads
   * them, and nothing is written into the working folder.
   */
  skillsHome(scratch: string): string {
    return join(scratch, "claude", "skills");
  }

  skillsArgv(_directories: readonly string[]): string[] {
    return [];
  }

  /** What goes in on stdin: the instructions, the conversation before this turn, and the user's message. */
  prompt(context: AiAgentContext): string | null {
    return conversationPrompt(context);
  }

  /** Claude Code is told about our endpoint by a file, not by its environment. */
  hostEnv(_plan: AiHostPlan): Record<string, string> {
    return {};
  }

  /** The events one line of `claude`'s stream-json output carries. */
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
    switch (row.type) {
      case "system":
        return this.system(row, line);
      case "stream_event":
        return this.streamEvent(row, line);
      case "assistant":
        return this.assistant(row, line);
      case "user":
        return this.user(row);
      case "result":
        return this.result(row);
      case "rate_limit_event":
        return [];
      default:
        return [{ type: "unrecognised", line, why: `unknown type '${row.type}'` }];
    }
  }

  // ── one type each ──────────────────────────────────────────────────────────

  private system(row: Row, line: string): AiCliEvent[] {
    const subtype = row.subtype;
    if (subtype === "init") {
      return [
        {
          type: "init",
          sessionId: text(row.session_id),
          model: typeof row.model === "string" ? row.model : null,
          version: typeof row.claude_code_version === "string" ? row.claude_code_version : null,
          permissionMode: typeof row.permissionMode === "string" ? row.permissionMode : null,
        },
      ];
    }
    if (typeof subtype === "string" && NOISE_SYSTEM.has(subtype)) {
      return [];
    }
    return [{ type: "unrecognised", line, why: `unknown system subtype '${text(subtype)}'` }];
  }

  private streamEvent(row: Row, line: string): AiCliEvent[] {
    const event = rowOf(row.event);
    switch (event.type) {
      case "message_start": {
        const message = rowOf(event.message);
        return [
          {
            type: "message_start",
            messageId: text(message.id),
            model: typeof message.model === "string" ? message.model : null,
          },
        ];
      }
      case "content_block_delta": {
        const delta = rowOf(event.delta);
        if (delta.type === "text_delta") {
          return [{ type: "text_delta", text: text(delta.text) }];
        }
        if (delta.type === "thinking_delta") {
          return [{ type: "reasoning_delta", text: text(delta.thinking) }];
        }
        // A signature, or the pieces of a tool's input: the finished block carries them.
        return [];
      }
      case "message_delta":
        return [
          {
            type: "message_end",
            stopReason: stopReason(rowOf(event.delta).stop_reason),
            usage: usageOf(event.usage),
          },
        ];
      case "message_stop":
        return [{ type: "message_stop" }];
      case "content_block_start": {
        const block = rowOf(event.content_block);
        if (block.type === "tool_use") {
          // A call begins: shown now, made from the finished block.
          return [{ type: "tool_use_start", toolUseId: text(block.id), name: this.plain(text(block.name)) }];
        }
        return [];
      }
      case "content_block_stop":
        return [];
      default:
        return [{ type: "unrecognised", line, why: `unknown stream event '${text(event.type)}'` }];
    }
  }

  private assistant(row: Row, line: string): AiCliEvent[] {
    const message = rowOf(row.message);
    const blocks = Array.isArray(message.content) ? message.content : [];
    if (row.error || row.is_api_error_message) {
      const said = blocks
        .filter((block) => isRow(block) && block.type === "text")
        .map((block) => text((block as Row).text))
        .join(" ");
      return [{ type: "api_error", message: said || text(row.error) }];
    }
    const events: AiCliEvent[] = [];
    for (const raw of blocks) {
      const block = rowOf(raw);
      let part: AiContent | null;
      try {
        part = this.part(block);
      } catch (error) {
        events.push({ type: "unrecognised", line, why: `unreadable block '${text(block.type)}': ${(error as Error).message}` });
        continue;
      }
      if (part === null) {
        if (block.type !== "thinking" && block.type !== "redacted_thinking") {
          events.push({ type: "unrecognised", line, why: `unknown block '${text(block.type)}'` });
        }
        continue;
      }
      events.push({
        type: "block",
        messageId: text(message.id),
        part,
        model: typeof message.model === "string" ? message.model : null,
        usage: usageOf(message.usage),
      });
    }
    return events;
  }

  private part(block: Row): AiContent | null {
    switch (block.type) {
      case "text":
        return AiTextSchema.parse({ text: text(block.text) });
      case "thinking": {
        const thinking = text(block.thinking);
        const signature = typeof block.signature === "string" && block.signature ? block.signature : null;
        return thinking || signature ? AiReasoningSchema.parse({ text: thinking, signature }) : null;
      }
      case "tool_use":
        return AiToolUseSchema.parse({ toolUseId: String(block.id), name: this.plain(String(block.name)), input: rowOf(block.input) });
      default:
        return null;
    }
  }

  private user(row: Row): AiCliEvent[] {
    const content = rowOf(row.message).content;
    if (!Array.isArray(content)) {
      return [];
    }
    return content
      .filter((block): block is Row => isRow(block) && block.type === "tool_result")
      .map(
        (block): AiCliEvent => ({
          type: "tool_result",
          toolUseId: text(block.tool_use_id),
          output: resultText(block.content),
          isError: Boolean(block.is_error),
        }),
      );
  }

  private result(row: Row): AiCliEvent[] {
    const subtype = text(row.subtype);
    let kind: string;
    if (row.is_error) {
      kind = text(row.terminal_reason) || subtype || "error";
    } else {
      kind = RESULT_KINDS[subtype] ?? (text(row.terminal_reason) || "completed");
    }
    const denials = Array.isArray(row.permission_denials) ? row.permission_denials : [];
    return [
      {
        type: "result",
        isError: Boolean(row.is_error) || subtype in RESULT_KINDS,
        kind,
        text: text(row.result),
        turns: typeof row.num_turns === "number" ? row.num_turns : null,
        costUsd: typeof row.total_cost_usd === "number" ? row.total_cost_usd : null,
        permissionDenials: denials.map((denial) => text(rowOf(denial).tool_name)),
        models: Object.keys(rowOf(row.modelUsage)),
        sessionId: row.session_id ? String(row.session_id) : null,
      },
    ];
  }
}

// ── small readers ──────────────────────────────────────────────────────────────

/** A session kept on disk: taken up (`resume`), or started under the id it is given (`sessionId`, a UUID). */
function session(options: Readonly<Record<string, unknown>>): string[] {
  if (options.resume) {
    return ["--resume", String(options.resume)];
  }
  const id = options.sessionId ?? options.session_id;
  if (id) {
    return ["--session-id", String(id)];
  }
  return [];
}

function usageOf(raw: unknown): AiUsage | null {
  if (!isRow(raw)) {
    return null;
  }
  return AiUsageSchema.parse({
    inputTokens: Number(raw.input_tokens ?? 0) || 0,
    outputTokens: Number(raw.output_tokens ?? 0) || 0,
    cacheReadTokens: Number(raw.cache_read_input_tokens ?? 0) || 0,
    cacheWriteTokens: Number(raw.cache_creation_input_tokens ?? 0) || 0,
  });
}

/** Anthropic's stop reasons are ours by name, apart from the full context window's. */
function stopReason(raw: unknown): AiStopReason | null {
  if (raw === "model_context_window_exceeded") {
    return AiStopReason.ContextWindow;
  }
  return typeof raw === "string" && STOP_REASONS.has(raw) ? (raw as AiStopReason) : null;
}

/** A tool result's text: a string, or a list of blocks whose text parts are joined. */
function resultText(content: unknown): string {
  if (typeof content === "string") {
    return content;
  }
  if (Array.isArray(content)) {
    return content
      .filter((block): block is Row => isRow(block) && block.type === "text")
      .map((block) => text(block.text))
      .join("\n");
  }
  return "";
}
