import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { AiCliEvent } from "@agent-harness/agent/harness/cli/Events";
import type { IAiCliBinding } from "@agent-harness/agent/harness/cli/Harness";
import type { AiHostPlan } from "@agent-harness/agent/harness/cli/Host";
import { conversationPrompt } from "@agent-harness/agent/harness/cli/Prompt";
import type { AiCliLaunch, AiCliRefusal, IAiCliModelEndpoint } from "@agent-harness/agent/harness/cli/Route";
import type { IAiHarnessServices } from "@agent-harness/agent/harness/Services";
import type { AiAgentContext } from "@agent-harness/agent/records/Context";
import type { IAiGenerator } from "@agent-harness/core/Execution";
import { AiStopReason, AiUsageSchema } from "@agent-harness/core/generation/Result";
import type { AiUsage } from "@agent-harness/core/generation/Result";
import { AiReasoningSchema, AiTextSchema, AiToolUseSchema } from "@agent-harness/core/Messages";
import type { AiResolvedModel } from "@agent-harness/core/models/Catalogue";
import { resolvedAddress } from "@agent-harness/core/models/Catalogue";
import { startModelGateway } from "../model-gateway";
import { mcpToolName, ownMcpTool } from "@agent-harness/core/McpNames";

/**
 * The Codex binding: how to start OpenAI's `codex` headless, and how to read what `codex exec --json` prints.
 *
 * Recorded against `codex-cli 0.161.0` (see `docs/MODEL_GATEWAY.md` for the sources and what was checked live against a
 * scripted local server). `codex exec --json` prints one JSON object per line: `thread.started`, `turn.started`,
 * `item.started` / `item.updated` / `item.completed` (items: `agent_message`, `reasoning`, `command_execution`,
 * `file_change`, `mcp_tool_call`, `web_search`, `todo_list`, `collab_tool_call`, `error`), `turn.completed` (with `usage`),
 * `turn.failed` and `error`. The parser is pure apart from the little state a turn needs (below): a line in, events out.
 *
 * What this binding does:
 *
 * - **Its model is always a route through our gateway.** Codex speaks only OpenAI's Responses API (`wire_api = "chat"`
 *   is refused by 0.161: "no longer supported"), so any model, an OpenAI one included, is reached through the local model
 *   gateway (`model-gateway/`, codec `openai-responses`), which calls the agent's own client. `startModelEndpoint` starts
 *   it and writes a **throw-away `CODEX_HOME`** (a `config.toml` with one custom provider `atlas`: the gateway's URL, the
 *   key's environment variable name, `wire_api = "responses"`), so the person's own `~/.codex` is never read or changed on
 *   a route. The per-turn token is in the process environment (`ATLAS_GATEWAY_TOKEN`), never in a file or an argument.
 * - **The ambient route** (no model) runs `codex` as the person has it, as the other bindings do.
 * - **No approvals channel.** `codex exec` never asks (a command outside its sandbox fails and the model is told): the
 *   guard is the **sandbox**: `read-only` unless the turn is a coding turn (`options.tools` has `shell`), then
 *   `workspace-write`; and `approval_policy = "never"`. Our tools are offered over MCP (`mcp_servers.atlas`), and only
 *   those that need no approval (`enabled_tools`): a tool that needs a person's yes is withheld, since Codex cannot ask.
 * - **Tools are the CLI's own**: `command_execution` is reported as the tool `shell`, `file_change` as `apply_patch`, our
 *   own MCP tools by their plain names.
 * - **No session resume**: the throw-away home keeps no transcript (`--ephemeral`).
 *
 * The prompt goes in on stdin (`-`), so nothing of the conversation is in an argument. No argument holds a double quote
 * (Windows refuses one when a `.cmd` shim is started): `-c key=value` is parsed by Codex as TOML and, when that fails, kept as
 * a raw string, so an address, a URL or a word needs no quotes, and a list uses TOML literal strings (`['a','b']`).
 */

export const NAME = "codex";
// The versions whose output this was written from (`codex --version` prints `codex-cli 0.161.0`).
export const RECORDED_AGAINST: readonly string[] = ["codex-cli 0.161."];

/** The environment variable the throw-away config names as the provider's key: it holds the gateway's per-turn token. */
export const TOKEN_ENV = "ATLAS_GATEWAY_TOKEN";
const MCP_TOKEN_ENV = "ATLAS_MCP_TOKEN";

/** The provider id the throw-away config defines. */
export const PROVIDER = "atlas";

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

/** A TOML basic string (JSON's escapes are TOML's for everything a path, an address or a URL holds). */
function toml(value: string): string {
  return JSON.stringify(value);
}

/** The `config.toml` of the throw-away `CODEX_HOME`: one provider, our gateway, on the Responses wire. */
export function codexConfig(url: string): string {
  return [
    `model_provider = ${toml(PROVIDER)}`,
    "",
    `[model_providers.${PROVIDER}]`,
    'name = "agent-kit model gateway"',
    `base_url = ${toml(`${url}/v1`)}`,
    `env_key = ${toml(TOKEN_ENV)}`,
    'wire_api = "responses"',
    "",
  ].join("\n");
}

/** The gateway and the home it wrote, stopped and removed together. */
class ModelEndpoint implements IAiCliModelEndpoint {
  constructor(
    readonly env: Readonly<Record<string, string>>,
    private readonly served: { stop(): Promise<void> },
    private readonly home: string,
  ) {}

  async stop(): Promise<void> {
    try {
      await this.served.stop();
    } finally {
      // a folder that cannot be removed (a file still locked) is left to the system's temp cleanup
      await rm(this.home, { recursive: true, force: true }).catch(() => undefined);
    }
  }
}

export class CodexBinding implements IAiCliBinding {
  readonly name = NAME;
  readonly executable = "codex";
  readonly recordedAgainst = RECORDED_AGAINST;
  /** The stream does not say the version: `codex --version`. */
  readonly versionArgv: readonly string[] = ["--version"];
  readonly versionEnv: Readonly<Record<string, string>> = {};
  /** `codex exec --json` carries no tool-call id of ours: an MCP call is told apart by its item id. */
  readonly callIdKey = "codex/itemId";
  /** A coding turn's built-ins: the shell and the patch tool, each running unasked inside the workspace sandbox. */
  readonly codingTools: readonly string[] = ["shell", "apply_patch"];
  readonly server: string;

  // The little state one turn needs: the message being built, the items already shown, the last thing said.
  private thread = "";
  private counter = 0;
  private message: string | null = null;
  private readonly shown = new Set<string>();
  private lastText = "";
  private turns = 0;

  constructor(server: string = "atlas") {
    this.server = server;
  }

  /** What the CLI calls one of our tools: Codex names an MCP tool by its server and its own name. */
  cliTool(tool: string): string {
    return mcpToolName(this.server, tool);
  }

  plain(tool: string): string {
    return ownMcpTool(this.server, tool) ?? tool;
  }

  /**
   * The arguments after `codex`: `exec`, JSON events, no session left behind, the sandbox the turn needs (`read-only`; a
   * coding turn, `workspace-write`), and the prompt from stdin (`-`). Nothing of the person's: web search is off, and
   * nothing is asked.
   */
  argv(_context: AiAgentContext, _step: IAiHarnessServices, options: Readonly<Record<string, unknown>>): string[] {
    const tools = Array.isArray(options.tools) ? options.tools.map(String) : [];
    const sandbox = tools.some((tool) => this.codingTools.includes(tool)) ? "workspace-write" : "read-only";
    return [
      "exec",
      "--json",
      "--skip-git-repo-check",
      "--ephemeral",
      "--color",
      "never",
      "--sandbox",
      sandbox,
      "-c",
      "approval_policy=never",
      "-c",
      "web_search=disabled",
      ...(options.model !== undefined && options.model !== null ? ["--model", String(options.model)] : []),
      "-",
    ];
  }

  /**
   * The launch for a model: always through the gateway, whatever the provider (the client speaks to it), under the model's
   * own `<provider>:<model>` address as the name Codex sends, and with the model's context window when the catalogue knows
   * it (Codex has no metadata for a name it does not know).
   */
  route(resolved: AiResolvedModel, _scratch: string): AiCliLaunch | AiCliRefusal {
    const address = resolvedAddress(resolved);
    const argv = ["-c", `model=${address}`];
    const window = resolved.capabilities.input.maxTokens;
    if (typeof window === "number" && window > 0) {
      argv.push("-c", `model_context_window=${window}`);
    }
    return {
      env: {},
      argv,
      files: {},
      description: `${resolved.provider.id} through the model gateway ${resolved.model.id}`,
      modelEndpoint: true,
    };
  }

  /**
   * The gateway for a route, and the throw-away `CODEX_HOME` that points Codex at it: its environment adds the home and
   * the per-turn token. Both go with the process.
   */
  async startModelEndpoint(generator: IAiGenerator, address: string): Promise<IAiCliModelEndpoint> {
    const served = await startModelGateway(generator, address);
    const home = await mkdtemp(join(tmpdir(), "atlas-codex-home-"));
    try {
      await writeFile(join(home, "config.toml"), codexConfig(served.url), "utf-8");
    } catch (error) {
      await served.stop();
      await rm(home, { recursive: true, force: true }).catch(() => undefined);
      throw error;
    }
    return new ModelEndpoint({ CODEX_HOME: home, [TOKEN_ENV]: served.token }, served, home);
  }

  /**
   * The channel: our tools over MCP (`mcp_servers.atlas`, a streamable HTTP server, its token from the environment), and
   * of them only those that run without asking: Codex has no way to ask a person before an MCP call in `exec`.
   */
  hostArgv(plan: AiHostPlan): string[] {
    const own = plan.allowed.filter((tool) => ownMcpTool(this.server, tool) !== null).map((tool) => this.plain(tool));
    if (plan.url === "" || own.length === 0) {
      return [];
    }
    const server = `mcp_servers.${this.server}`;
    return [
      "-c",
      `${server}.url=${plan.url}`,
      "-c",
      `${server}.bearer_token_env_var=${MCP_TOKEN_ENV}`,
      "-c",
      `${server}.enabled_tools=[${own.map(literal).join(",")}]`,
      // `codex exec` never asks: without this an MCP call is refused ("MCP tool call requires approval, but approval policy is never"),
      // found live. Only the tools of `enabled_tools` (those that need no approval of ours) are offered, so approving them is the rule, not a loosening.
      "-c",
      `${server}.default_tools_approval_mode=approve`,
    ];
  }

  hostEnv(plan: AiHostPlan): Record<string, string> {
    return plan.token ? { [MCP_TOKEN_ENV]: plan.token } : {};
  }

  /** Where the CLI would find skills: Codex loads them from its own home, which is the route's throw-away one. Not used. */
  skillsHome(scratch: string): string {
    return join(scratch, "codex", "skills");
  }

  skillsArgv(_directories: readonly string[]): string[] {
    return [];
  }

  /** What goes in on stdin: the instructions, the conversation before this turn, and the user's message. */
  prompt(context: AiAgentContext): string | null {
    return conversationPrompt(context);
  }

  /** The events one line of `codex exec --json` carries. */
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
      case "thread.started":
        this.thread = text(row.thread_id);
        this.counter = 0;
        this.message = null;
        this.shown.clear();
        this.lastText = "";
        this.turns = 0;
        return [{ type: "init", sessionId: this.thread, model: null, version: null, permissionMode: null }];
      case "turn.started":
        return [];
      case "turn.completed":
        return this.completed(rowOf(row.usage));
      case "turn.failed": {
        const message = text(rowOf(row.error).message) || "the turn failed";
        return [
          { type: "api_error", message },
          { type: "result", isError: true, kind: "turn_failed", text: message, turns: this.turns, sessionId: this.thread || null },
        ];
      }
      case "error":
        // a stream error Codex retries, or the one a `turn.failed` follows: kept, not read as the end
        return [{ type: "unrecognised", line, why: `error: ${text(row.message)}` }];
      case "item.started":
      case "item.updated":
      case "item.completed":
        return this.item(row.type, rowOf(row.item), line);
      default:
        return [{ type: "unrecognised", line, why: `unknown type '${row.type}'` }];
    }
  }

  // ── the end of a turn ───────────────────────────────────────────────────────

  private completed(usage: Row): AiCliEvent[] {
    const message = this.message;
    this.message = null;
    const events: AiCliEvent[] = [];
    if (message !== null) {
      events.push({ type: "message_end", stopReason: AiStopReason.EndTurn, usage: usageOf(usage) });
      events.push({ type: "message_stop" });
    }
    events.push({
      type: "result",
      isError: false,
      kind: "completed",
      text: this.lastText,
      turns: this.turns,
      sessionId: this.thread || null,
    });
    return events;
  }

  // ── items ───────────────────────────────────────────────────────────────────

  /** The id of the model message being built: reasoning, text and the calls after it are one message. */
  private current(): string {
    if (this.message === null) {
      this.counter += 1;
      this.message = `${this.thread || "codex"}-m${this.counter}`;
    }
    return this.message;
  }

  private item(kind: string, item: Row, line: string): AiCliEvent[] {
    const id = text(item.id);
    const done = kind === "item.completed";
    switch (item.type) {
      case "agent_message": {
        if (!done) {
          return [];
        }
        const said = text(item.text);
        this.lastText = said;
        return said ? [{ type: "block", messageId: this.current(), part: AiTextSchema.parse({ text: said }) }] : [];
      }
      case "reasoning": {
        const said = text(item.text);
        return done && said ? [{ type: "block", messageId: this.current(), part: AiReasoningSchema.parse({ text: said }) }] : [];
      }
      case "command_execution":
        return this.call(kind, id, "shell", { command: text(item.command) }, () => ({
          output: text(item.aggregated_output),
          isError: item.status === "failed" || item.status === "declined" || (typeof item.exit_code === "number" && item.exit_code !== 0),
        }));
      case "file_change": {
        const changes = Array.isArray(item.changes) ? item.changes.map(rowOf) : [];
        const input = { changes: changes.map((change) => ({ path: text(change.path), kind: text(change.kind) })) };
        return this.call(kind, id, "apply_patch", input, () => ({
          output: changes.map((change) => `${text(change.kind)} ${text(change.path)}`).join("\n"),
          isError: item.status === "failed",
        }));
      }
      case "mcp_tool_call": {
        const name = text(item.server) === this.server ? text(item.tool) : mcpToolName(text(item.server), text(item.tool));
        return this.call(kind, id, name, rowOf(item.arguments), () => {
          const error = rowOf(item.error);
          const content = Array.isArray(rowOf(item.result).content) ? (rowOf(item.result).content as unknown[]) : [];
          const output = content.map((part) => text(rowOf(part).text)).filter((part) => part).join("\n");
          return { output: text(error.message) || output, isError: item.status === "failed" || !!error.message };
        });
      }
      case "web_search":
        return this.call(kind, id, "web_search", { query: text(item.query) }, () => ({ output: "", isError: false }));
      case "todo_list":
        return [];
      default:
        return [{ type: "unrecognised", line, why: `unknown item '${text(item.type)}'` }];
    }
  }

  /**
   * One tool call of the CLI: shown whole when it starts (the message it is in is complete: it can ask for nothing more),
   * and ended by its result. A call whose start was never printed is shown just before its result.
   */
  private call(
    kind: string,
    id: string,
    name: string,
    input: Row,
    result: () => { readonly output: string; readonly isError: boolean },
  ): AiCliEvent[] {
    const events: AiCliEvent[] = [];
    if (!this.shown.has(id)) {
      this.shown.add(id);
      this.turns += 1;
      events.push({ type: "block", messageId: this.current(), part: AiToolUseSchema.parse({ toolUseId: id, name, input }) });
      events.push({ type: "message_stop" });
      this.message = null;
    }
    if (kind === "item.completed") {
      const outcome = result();
      events.push({ type: "tool_result", toolUseId: id, output: outcome.output, isError: outcome.isError });
    }
    return events;
  }
}

/** Codex's `input_tokens` counts what was cached; ours keeps the two apart. */
function usageOf(raw: Row): AiUsage {
  const input = Number(raw.input_tokens ?? 0) || 0;
  const cached = Number(raw.cached_input_tokens ?? 0) || 0;
  return AiUsageSchema.parse({
    inputTokens: Math.max(0, input - cached),
    outputTokens: Number(raw.output_tokens ?? 0) || 0,
    cacheReadTokens: cached,
    cacheWriteTokens: Number(raw.cache_write_input_tokens ?? 0) || 0,
  });
}

/**
 * A TOML literal string (single quotes): a tool's name, which is a plain identifier. A double quote is refused by Windows when
 * a `.cmd` shim is started (`cmd.exe` syntax), so no argument of this binding holds one.
 */
function literal(name: string): string {
  if (!/^[A-Za-z0-9_.-]+$/.test(name)) {
    throw new Error(`a tool name that is not a plain identifier cannot be given to Codex: ${JSON.stringify(name)}`);
  }
  return `'${name}'`;
}
