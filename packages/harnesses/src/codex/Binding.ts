import { HarnessId } from "@agent-harness/core/Harnesses";
import { descriptorOf } from "../availability/Descriptors";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { AiPermissionMode, RUNTIME, cliEnvironment, conversationPrompt, type CliReplayRequest, type IAiHarnessServices, type AiAgentContext, type CliReplayLimits } from "@agent-harness/agent/Authoring";
import type { AiCliEvent } from "@agent-harness/agent/Authoring";
import type { IAiCliBinding } from "@agent-harness/agent/Authoring";
import type { AiHostPlan } from "@agent-harness/agent/Authoring";
import type { AiCliLaunch, AiCliRefusal, IAiCliModelEndpoint } from "@agent-harness/agent/Authoring";
import { CODEX_INPUT_CHARACTERS, type IAiGenerator, resolvedAddress } from "@agent-harness/core/Authoring";
import type { AiResolvedModel } from "@agent-harness/core/Authoring";
import { AGHA_MCP_SERVER, mcpToolName, ownMcpTool } from "@agent-harness/core/Authoring";
import { documentedHarnessModelLimits } from "../availability/KnownModelLimits";
import { startModelGateway } from "../model-gateway";
import { CodexApprovalPolicy, CodexSandbox, CodexTool, CodexModelRouteKind, nativeCodexModelId, type CodexModelRoute } from "./Protocol";
import { CodexReader } from "./Reader";
import { codexSessionExists } from "../NativeSession";


export const NAME = "codex";

export const TOKEN_ENV = "AGHA_GATEWAY_TOKEN";
const MCP_TOKEN_ENV = "AGHA_MCP_TOKEN";

export const PROVIDER = AGHA_MCP_SERVER;

function toml(value: string): string {
  return JSON.stringify(value);
}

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

class ModelEndpoint implements IAiCliModelEndpoint {
  constructor(
    readonly env: Readonly<Record<string, string>>,
    private readonly served: { stop(): Promise<void> },
    private readonly home: string | null,
  ) {}

  async stop(): Promise<void> {
    try {
      await this.served.stop();
    } finally {
      if (this.home !== null) await rm(this.home, { recursive: true, force: true }).catch(() => undefined);
    }
  }
}

export function sandboxFor(options: Readonly<Record<string, unknown>>, codingTools: readonly string[]): CodexSandbox {
  const tools = Array.isArray(options.tools) ? options.tools.map(String) : [];
  return tools.some((tool) => codingTools.includes(tool)) ? CodexSandbox.WorkspaceWrite : CodexSandbox.ReadOnly;
}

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
  const sandbox = Array.isArray(options.tools) ? sandboxFor(options, codingTools) : CodexSandbox.WorkspaceWrite;
  return {
    approvalPolicy: sandbox === CodexSandbox.WorkspaceWrite ? CodexApprovalPolicy.Untrusted : CodexApprovalPolicy.OnRequest,
    sandbox,
  };
}

export class CodexBinding implements IAiCliBinding {
  readonly imageInput = "native" as const;
  readonly name = NAME;
  readonly maxInputCharacters = CODEX_INPUT_CHARACTERS;
  readonly executable = "codex";
  readonly minimumVersion = descriptorOf(HarnessId.Codex).minimumVersion;
  readonly versionArgv: readonly string[] = ["--version"];
  readonly versionEnv: Readonly<Record<string, string>> = {};
  readonly callIdKey = "codex/itemId";
  readonly codingTools: readonly string[] = [CodexTool.Shell, CodexTool.ApplyPatch];
  readonly server: string;

  private reader: CodexReader;

  constructor(server: string = AGHA_MCP_SERVER) {
    this.server = server;
    this.reader = new CodexReader(server);
  }

  cliTool(tool: string): string {
    return mcpToolName(this.server, tool);
  }

  plain(tool: string): string {
    return ownMcpTool(this.server, tool) ?? tool;
  }

  environment(): Record<string, string> {
    return cliEnvironment(null, { names: [...RUNTIME, "CODEX_HOME"] });
  }

  prepareSession(options: Record<string, unknown>, env: Record<string, string>, _stateDir: string | null, cwd: string): void {
    if (env.CODEX_HOME) env.CODEX_HOME = resolve(cwd, env.CODEX_HOME);
    if (typeof options.resume === "string" && !codexSessionExists(options.resume, env)) {
      delete options.resume;
      options.replayHistory = true;
      options.replayFromMessageId = null;
      options.resumeNote = "The native Codex thread is missing; a new thread was started with local history";
    }
  }

  argv(context: AiAgentContext, _step: IAiHarnessServices, options: Readonly<Record<string, unknown>>): string[] {
    this.reader = new CodexReader(this.server, context.turn.turnId);
    return [
      "app-server",
      "-c",
      "web_search=disabled",
      ...((options.codexRoute as CodexModelRoute | undefined)?.kind === CodexModelRouteKind.Account ? ["-c", "model_provider=openai"] : []),
      ...(options.model !== undefined && options.model !== null ? ["-c", `model=${String(options.model)}`] : []),
    ];
  }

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

  async startModelEndpoint(generator: IAiGenerator, address: string, stateDir: string | null = null): Promise<IAiCliModelEndpoint> {
    const served = await startModelGateway(generator, address);
    let home: string | null = null;
    try {
      home = stateDir === null ? await mkdtemp(join(tmpdir(), "agha-codex-home-")) : resolve(stateDir, "codex");
      await mkdir(home, { recursive: true });
      await writeFile(join(home, "config.toml"), codexConfig(served.url), "utf-8");
    } catch (error) {
      await served.stop();
      if (stateDir === null && home !== null) await rm(home, { recursive: true, force: true }).catch(() => undefined);
      throw error;
    }
    return new ModelEndpoint({ CODEX_HOME: home, [TOKEN_ENV]: served.token }, served, stateDir === null ? home : null);
  }

  hostArgv(plan: AiHostPlan): string[] {
    const own = [...new Set(plan.tools.filter((tool) => ownMcpTool(this.server, tool) !== null).map((tool) => this.plain(tool)))];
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

  replayRequest(context: AiAgentContext, limits?: CliReplayLimits, options?: Readonly<Record<string, unknown>>): CliReplayRequest | null {
    if (typeof options?.resume === "string" && options.resume !== "" && options.replayHistory !== true) return null;
    const route = options?.codexRoute as CodexModelRoute | undefined;
    const model = route?.kind === CodexModelRouteKind.Account ? nativeCodexModelId(context.settings.modelId) ?? route.modelId : null;
    return {
      limits: limits ?? (model === null ? undefined : documentedHarnessModelLimits(model)),
      maxInputCharacters: this.maxInputCharacters,
      replayFromMessageId: typeof options?.replayFromMessageId === "string" ? options.replayFromMessageId : null,
      ...(options?.replayHistory === true ? { force: true } : {}),
    };
  }

  prompt(context: AiAgentContext, limits?: CliReplayLimits, options?: Readonly<Record<string, unknown>>): string {
    const replay = this.replayRequest(context, limits, options);
    const replayHistory = typeof options?.replayHistory === "boolean" ? options.replayHistory : replay !== null;
    return conversationPrompt(context, replay?.limits, {
      replayHistory,
      replayFromMessageId: typeof options?.replayFromMessageId === "string" ? options.replayFromMessageId : replay?.replayFromMessageId ?? null,
      maxInputCharacters: this.maxInputCharacters,
    });
  }

  parse(line: string): AiCliEvent[] {
    return this.reader.parse(line);
  }
}

function literal(name: string): string {
  if (!/^[A-Za-z0-9_.-]+$/.test(name)) {
    throw new Error(`a tool name that is not a plain identifier cannot be given to Codex: ${JSON.stringify(name)}`);
  }
  return `'${name}'`;
}
