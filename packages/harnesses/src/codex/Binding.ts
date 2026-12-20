import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AiPermissionMode, RUNTIME, cliEnvironment, conversationPrompt, type IAiHarnessServices, type AiAgentContext } from "@agent-harness/agent";
import type { AiCliEvent } from "@agent-harness/agent/harness/cli/Events";
import type { IAiCliBinding } from "@agent-harness/agent/harness/cli/Harness";
import type { AiHostPlan } from "@agent-harness/agent/harness/cli/Host";
import type { AiCliLaunch, AiCliRefusal, IAiCliModelEndpoint } from "@agent-harness/agent/harness/cli/Route";
import { type IAiGenerator, resolvedAddress } from "@agent-harness/core";
import type { AiResolvedModel } from "@agent-harness/core/models/Catalogue";
import { AGHA_MCP_SERVER, mcpToolName, ownMcpTool } from "@agent-harness/core/McpNames";
import { startModelGateway } from "../model-gateway";
import { CODEX_RECORDED_AGAINST, CodexApprovalPolicy, CodexSandbox, CodexTool, CodexModelRouteKind, type CodexModelRoute } from "./Protocol";
import { CodexReader } from "./Reader";

/**
 * The Codex binding: how to start OpenAI's `codex` as an app-server, and how to read what it notifies. The turn itself is
 * driven by `CodexAppServerHarness` (JSON-RPC both ways, so a server request can be answered); this is what it shares with
 * `CliHarness`: the arguments, the route, the channel to our tools and the reader of the notifications. The wire is in
 * `Protocol.ts`, its reading in `Reader.ts`, a turn's life in `Turn.ts`.
 *
 * - **A model is a route through our gateway.** Codex speaks only OpenAI's Responses API (`wire_api = "chat"` is refused by
 *   0.161 and later), so any model is reached through the local model gateway (`model-gateway/`, codec `openai-responses`).
 *   `startModelEndpoint` starts it and writes a **throw-away `CODEX_HOME`** (a `config.toml` with one custom provider
 *   `agha`), so the person's own `~/.codex` is never read or changed on a route. The per-turn token is in the process
 *   environment (`AGHA_GATEWAY_TOKEN`), never in a file or an argument.
 * - **The ambient route** (no model, `allowAmbientLogin`) runs `codex` as the person has it: their own `codex login`, read
 *   from their own home. No token is copied: the environment holds only what a process needs to start.
 * - **Approvals are held.** The thread is started with `approvalPolicy: on-request`; a command or a change outside the
 *   sandbox arrives as a server request and is put to `AiCliHost.approve`. The sandbox is `read-only` unless the turn is a
 *   coding turn (`options.tools` has `shell`), then `workspace-write`.
 * - **Tools are the CLI's own**: `commandExecution` is the tool `shell`, `fileChange` `apply_patch`, our MCP tools their plain names.
 *
 * No argument holds a double quote (Windows refuses one when a `.cmd` shim is started): `-c key=value` is parsed by Codex as
 * TOML and, when that fails, kept as a raw string, so an address, a URL or a word needs no quotes, and a list uses TOML
 * literal strings (`['a','b']`).
 */

export const NAME = "codex";
// The versions whose protocol this was written from (`codex --version` prints `codex-cli 0.178.0`).
export const RECORDED_AGAINST: readonly string[] = CODEX_RECORDED_AGAINST;

/** The environment variable the throw-away config names as the provider's key: it holds the gateway's per-turn token. */
export const TOKEN_ENV = "AGHA_GATEWAY_TOKEN";
const MCP_TOKEN_ENV = "AGHA_MCP_TOKEN";

/** The provider id the throw-away config defines. */
export const PROVIDER = AGHA_MCP_SERVER;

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

/** The sandbox a turn runs in: `workspace-write` for a coding turn (`options.tools` has a coding built-in), else `read-only`. */
export function sandboxFor(options: Readonly<Record<string, unknown>>, codingTools: readonly string[]): CodexSandbox {
  const tools = Array.isArray(options.tools) ? options.tools.map(String) : [];
  return tools.some((tool) => codingTools.includes(tool)) ? CodexSandbox.WorkspaceWrite : CodexSandbox.ReadOnly;
}

/** Translate our permission mode to Codex's `approvalPolicy` and `sandbox`. Read-only agents always stay in `read-only`. */
export function codexPermissionsFor(
  mode: AiPermissionMode,
  options: Readonly<Record<string, unknown>>,
  codingTools: readonly string[],
  readOnly = false,
): { readonly approvalPolicy: (typeof CodexApprovalPolicy)[keyof typeof CodexApprovalPolicy]; readonly sandbox: CodexSandbox } {
  if (readOnly) {
    const approvalPolicy =
      mode === AiPermissionMode.Bypass || mode === AiPermissionMode.Autonomous
        ? CodexApprovalPolicy.Never
        : CodexApprovalPolicy.OnRequest;
    return { approvalPolicy, sandbox: CodexSandbox.ReadOnly };
  }
  if (mode === AiPermissionMode.Bypass || mode === AiPermissionMode.Autonomous) {
    return { approvalPolicy: CodexApprovalPolicy.Never, sandbox: CodexSandbox.DangerFullAccess };
  }
  if (mode === AiPermissionMode.Auto) {
    return { approvalPolicy: CodexApprovalPolicy.OnRequest, sandbox: CodexSandbox.WorkspaceWrite };
  }
  // Manual ("Always ask"): write-capable sessions and delegates (where `options.tools` is unset or includes coding tools)
  // run in `workspace-write` with `untrusted` approval so reads proceed and writes in the worktree prompt for approval
  // rather than being blocked by a `read-only` sandbox. An explicit non-coding tool list stays `read-only`.
  const sandbox = Array.isArray(options.tools) ? sandboxFor(options, codingTools) : CodexSandbox.WorkspaceWrite;
  return {
    approvalPolicy: sandbox === CodexSandbox.WorkspaceWrite ? CodexApprovalPolicy.Untrusted : CodexApprovalPolicy.OnRequest,
    sandbox,
  };
}

export class CodexBinding implements IAiCliBinding {
  readonly name = NAME;
  readonly executable = "codex";
  readonly recordedAgainst = RECORDED_AGAINST;
  /** The protocol does not say the version before a turn: `codex --version`. */
  readonly versionArgv: readonly string[] = ["--version"];
  readonly versionEnv: Readonly<Record<string, string>> = {};
  /** An MCP call carries no tool-call id of ours: it is told apart by its item id. */
  readonly callIdKey = "codex/itemId";
  /** A coding turn's built-ins: the shell and the patch tool, each running unasked inside the workspace sandbox. */
  readonly codingTools: readonly string[] = [CodexTool.Shell, CodexTool.ApplyPatch];
  readonly server: string;

  private reader: CodexReader;

  constructor(server: string = AGHA_MCP_SERVER) {
    this.server = server;
    this.reader = new CodexReader(server);
  }

  /** What the CLI calls one of our tools: Codex names an MCP tool by its server and its own name. */
  cliTool(tool: string): string {
    return mcpToolName(this.server, tool);
  }

  plain(tool: string): string {
    return ownMcpTool(this.server, tool) ?? tool;
  }

  /**
   * The ambient route's environment: what a process needs to start, and the person's own `CODEX_HOME`. Never a model key: the
   * default allowlist would copy `ANTHROPIC_API_KEY`, and `OPENAI_API_KEY` must not reach the child either (a person's own
   * login is the ambient route; a key is a different route that does not exist here).
   */
  environment(): Record<string, string> {
    return cliEnvironment(null, { names: [...RUNTIME, "CODEX_HOME"] });
  }

  /** The arguments after `codex`: the app-server, with web search off. A new turn starts a new reader. */
  argv(_context: AiAgentContext, _step: IAiHarnessServices, options: Readonly<Record<string, unknown>>): string[] {
    this.reader = new CodexReader(this.server);
    return [
      "app-server",
      "-c",
      "web_search=disabled",
      ...((options.codexRoute as CodexModelRoute | undefined)?.kind === CodexModelRouteKind.Account ? ["-c", "model_provider=openai"] : []),
      ...(options.model !== undefined && options.model !== null ? ["-c", `model=${String(options.model)}`] : []),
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
    const home = await mkdtemp(join(tmpdir(), "agha-codex-home-"));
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
   * The channel: our tools over MCP (`mcp_servers.agha`, a streamable HTTP server, its token from the environment), and
   * of them only those that need no approval of ours (`enabled_tools`: a tool that needs a person's yes is not offered, so
   * `default_tools_approval_mode=approve` approves none that should ask).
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

  /** What goes in `turn/start`: the instructions, the conversation before this turn, and the user's message. */
  prompt(context: AiAgentContext): string | null {
    return conversationPrompt(context);
  }

  /** The events one notification carries; the harness puts each as the line `{ "method": ..., "params": ... }`. */
  parse(line: string): AiCliEvent[] {
    return this.reader.parse(line);
  }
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
