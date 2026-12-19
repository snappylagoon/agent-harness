/**
 * `AcpHarness`: an ACP agent (Grok, Antigravity) as a harness. The loop is the agent's; we report what it does as signals.
 *
 * One instance runs one turn at a time. A turn: refuse to start when the agent could write and nobody can approve
 * (`cli_approval_unavailable`, as `CliHarness` does), start the agent, open a session (new, or loaded to resume),
 * send the prompt, and read one queue: `session/update`s, the asks and answers of `AiHost` (a permission request
 * waits for a person), and the way the prompt ended. Everything reaches `drive` as `AiHarnessSignal`s.
 *
 * Capabilities are honest. `approvals: "hold"` because the agent asks `session/request_permission` and we hold its
 * answer for a person. UNCONFIRMED for Grok and Antigravity until the live gate: no vendor login was available to confirm that the
 * real `grok agent stdio` or `agy acp` asks permission before a write. `graph`, `suspend` and `graphEvents` are false. Not
 * `CLI_CAPABILITIES`.
 *
 * `stop()` asks the agent to cancel (the `session/cancel` notification). When it does not confirm in time, the client
 * kills the process tree (`taskkill /T /F` on Windows). With no turn running it kills at once.
 */
import {
  AGHA_MCP_SERVER,
  AiCallErrorKind,
  AiErrorCode,
  AiResolvedTextSettingsSchema,
  HarnessId,
  aiCallError,
  aiMessageSentText,
  aiReasoningEffortToStandard,
} from "@agent-harness/core";
import { adaptReasoningEffort } from "@agent-harness/core/ModelSelection";
import {
  AiCliHost,
  AiPermissionMode,
  AiShellProfile,
  AiToolAccess,
  aiPermissionSettingsEffectiveMode,
  classifyCommand,
  commandLinesOf,
  failedEnd,
  aiHarnessCapabilities,
  AiSignalHarness,
  type IAiCliNaming,
  type IAiHarnessServices,
  type AiHarnessEnd,
  type AiHarnessSignal,
  type AiAgentContext,
  conversationPrompt,
} from "@agent-harness/agent";
import {
  AcpSessionUpdateKind,
  AcpToolKind,
  type AcpMcpServer,
  type AcpRequestPermissionParams,
  type AcpRequestPermissionResult,
  type AcpSessionUpdate,
} from "@agent-harness/acp";
import { acpChildEnv } from "./AcpProcess";
import { AcpClient, AcpStartError, type AcpClientHandlers, type AcpClientOptions, type AcpPromptOutcome } from "./AcpClient";
import {
  ACP_TOOL_NAMES,
  AcpTurnSignals,
  endOfStopReason,
  failedAcpEnd,
  PERMISSION_CANCELLED,
  permissionOutcome,
  toolInputOf,
  toolNameOfKind,
} from "./AcpSignals";
import { canCancel } from "./AcpSession";
import type { AcpDialect } from "./Dialect";

export type AcpHarnessOptions = {
  readonly dialect: AcpDialect;
  readonly cwd: string;
  /** Replaces the executable (a stub, or a path found by the probe). */
  readonly command?: readonly string[] | null;
  /** The child's whole environment, when the caller built it; none: the dialect's allowlist of `processEnv`. */
  readonly env?: Readonly<Record<string, string>> | null;
  /** A resolved `XAI_API_KEY`-style secret value for the API-key route; none: the person's own login. */
  readonly apiKey?: string | null;
  /** The process environment the allowlist is taken from (tests give their own). */
  readonly processEnv?: Readonly<Record<string, string | undefined>>;
  /** `resume` is the agent's session id from an earlier turn; it is used only with `session/load`. */
  readonly options?: Readonly<Record<string, unknown>> | null;
  readonly cancelTimeoutMs?: number;
  /** Native model id chosen for the ACP agent (e.g. `gemini-4-neon`). When set (or `nativeModel: true`), bypasses gateway catalogue lookup. */
  readonly model?: string | null;
  /** When true, the ACP agent owns its model catalogue and `textSettings` resolves native model/reasoning settings directly. */
  readonly nativeModel?: boolean;
  /** Tests: build the client over a scripted peer instead of a process. */
  readonly clientFactory?: (options: AcpClientOptions) => AcpClient;
};

type Item =
  | { readonly type: "update"; readonly update: AcpSessionUpdate }
  | { readonly type: "outcome"; readonly outcome: AcpPromptOutcome }
  | { readonly type: "lost"; readonly reason: string };

const ACP_NAMING: IAiCliNaming = {
  server: AGHA_MCP_SERVER,
  callIdKey: "acp/toolCallId",
  cliTool: (tool: string): string => tool,
  plain: (tool: string): string => tool,
};

function isItem(value: unknown): value is Item {
  return typeof value === "object" && value !== null && "type" in value;
}

export interface AntigravityPermissions {
  /** ACP `session/set_mode` value (`default` or `auto`). */
  readonly modeId: "default" | "auto";
  /** Whether `--dangerously-skip-permissions` is passed to `agy acp`. */
  readonly skipPermissions: boolean;
}

/**
 * Translate our permission mode to Antigravity's ACP mode and `--dangerously-skip-permissions` flag.
 * Read-only agents (`tools.access: read` or `shell_profile: read_only`) always stay in `default` mode
 * without `--dangerously-skip-permissions` so `AcpHarness.permission` enforces their read-only ceiling.
 */
export function antigravityPermissionsFor(
  mode: AiPermissionMode,
  readOnly = false,
): AntigravityPermissions {
  if (readOnly) {
    return { modeId: "default", skipPermissions: false };
  }
  if (mode === AiPermissionMode.Bypass || mode === AiPermissionMode.Autonomous) {
    return { modeId: "auto", skipPermissions: true };
  }
  if (mode === AiPermissionMode.Auto) {
    return { modeId: "auto", skipPermissions: false };
  }
  return { modeId: "default", skipPermissions: false };
}

export class AcpHarness extends AiSignalHarness {
  override capabilities = aiHarnessCapabilities({
    approvals: "hold",
    needs: new Set(["cli", "filesystem"]),
  });

  /** Why the last requested resume did not happen, for a person; `null` otherwise. */
  resumeNote: string | null = null;

  /** The agent's session id of the last turn: what `options.resume` takes next time. */
  sessionId: string | null = null;

  private host: AiCliHost | null = null;
  private client: AcpClient | null = null;
  private turnId = "";
  private selectedModel: string | null = null;
  private selectedThoughtLevel: string | null = null;

  constructor(private readonly config: AcpHarnessOptions) {
    super();
    this.name = config.dialect.harness;
    this.selectedModel = config.model ?? null;
  }

  async textSettings(model: string, values: Readonly<Record<string, unknown>>) {
    if (this.config.nativeModel !== true) return null;
    const chosen = typeof model === "string" && model !== "" && !model.includes(":") ? model : this.config.model ?? null;
    this.selectedModel = chosen;
    this.selectedThoughtLevel = null;
    const result = AiResolvedTextSettingsSchema.safeParse({ modelId: chosen ?? model, maxOutputTokens: 8192, ...values });
    if (!result.success) {
      return aiCallError({ kind: AiCallErrorKind.Request, code: AiErrorCode.InvalidRequest, message: `Invalid ${this.config.dialect.displayName} turn settings`, retryable: false });
    }
    if (result.data.reasoning !== undefined) {
      const effort = adaptReasoningEffort(result.data.reasoning, { supportedEfforts: ["low", "medium", "high", "xhigh"] });
      if (effort !== undefined) {
        const standard = aiReasoningEffortToStandard(effort);
        this.selectedThoughtLevel = standard === "max" ? "xhigh" : standard;
      }
    }
    return result.data;
  }

  override stop(): void {
    const client = this.client;
    if (client === null) return;
    if (canCancel(client.state)) client.cancel(this.turnId);
    else void client.close("stopped");
  }

  override held(): number {
    return this.host !== null ? this.host.held() : 0;
  }

  override async *signals(
    context: AiAgentContext,
    step: IAiHarnessServices,
  ): AsyncGenerator<AiHarnessSignal, void, undefined> {
    const { dialect } = this.config;
    const host = new AiCliHost(ACP_NAMING, step, ACP_TOOL_NAMES, { context });
    this.host = host;
    const risky = host.refusal();
    if (risky.length > 0) {
      yield failedEnd(
        AiErrorCode.CliApprovalUnavailable,
        `${this.name} would hold ${risky.join(", ")}, which can change things, and nobody can approve a call here`,
      );
      return;
    }
    const turnId = step.ids();
    this.turnId = turnId;
    const mapper = new AcpTurnSignals({ turnId, address: context.settings.modelId });
    const seen = new Set<string>();
    const permissionMode = step.permissions ? aiPermissionSettingsEffectiveMode(step.permissions) : AiPermissionMode.Manual;
    const readOnly = step.toolAccess === AiToolAccess.Read || step.permissions?.shellProfile === AiShellProfile.ReadOnly;
    const handlers: AcpClientHandlers = {
      onUpdate: (update) => {
        if (update.sessionUpdate === AcpSessionUpdateKind.ToolCall || update.sessionUpdate === AcpSessionUpdateKind.ToolCallUpdate) {
          seen.add(update.toolCallId);
        }
        host.inbox.put({ type: "update", update } satisfies Item);
      },
      onPermission: (params) => this.permission(host, mapper, seen, params, readOnly),
      onTurnLost: (reason) => host.inbox.put({ type: "lost", reason } satisfies Item),
    };
    const isAntigravity = dialect.harness === HarnessId.Antigravity;
    const antigravityPermissions = isAntigravity ? antigravityPermissionsFor(permissionMode, readOnly) : null;
    const activeDialect =
      antigravityPermissions?.skipPermissions && !dialect.argv.includes("--dangerously-skip-permissions")
        ? { ...dialect, argv: [...dialect.argv, "--dangerously-skip-permissions"] }
        : dialect;
    const plan = host.hasTools ? await host.open() : null;
    const mcpServers: AcpMcpServer[] =
      plan !== null && plan.url !== ""
        ? [
            {
              type: "http",
              name: AGHA_MCP_SERVER,
              url: plan.url,
              headers: plan.token !== "" ? [{ name: "Authorization", value: `Bearer ${plan.token}` }] : [],
            },
          ]
        : [];
    let client: AcpClient | null = null;
    try {
      const clientOptions: AcpClientOptions = {
        dialect: activeDialect,
        cwd: this.config.cwd,
        handlers,
        mcpServers,
        cancelTimeoutMs: this.config.cancelTimeoutMs,
      };
      const parentEnv = this.config.processEnv ?? process.env;
      client =
        this.config.clientFactory?.(clientOptions) ??
        AcpClient.start({
          ...clientOptions,
          command: this.config.command ?? null,
          env: acpChildEnv(this.config.env ?? dialect.env(parentEnv, this.config.apiKey ?? null), parentEnv),
        });
      this.client = client;
      const resumeId = typeof this.config.options?.resume === "string" ? this.config.options.resume : null;
      let opened;
      try {
        opened = await client.open(resumeId);
      } catch (error) {
        if (error instanceof AcpStartError) {
          yield failedEnd(error.code, error.message);
          return;
        }
        throw error;
      }
      this.sessionId = opened.sessionId;
      this.resumeNote = opened.resumeNote;
      if (antigravityPermissions !== null) {
        await client.setMode(antigravityPermissions.modeId);
      }
      if (this.selectedModel !== null && this.selectedModel !== "") {
        await client.setConfigOption("model", this.selectedModel);
      }
      if (this.selectedThoughtLevel !== null && this.selectedThoughtLevel !== "") {
        await client.setConfigOption("thought_level", this.selectedThoughtLevel);
      }
      const text = opened.resumed ? firstUserText(context) : conversationPrompt(context);
      void client.prompt(turnId, text).then((outcome) => host.inbox.put({ type: "outcome", outcome } satisfies Item));
      yield* this.read(host, mapper);
    } finally {
      this.client = null;
      if (client !== null) {
        await client.close("the turn ended");
      }
      await host.aclose();
    }
  }

  private async *read(host: AiCliHost, mapper: AcpTurnSignals): AsyncGenerator<AiHarnessSignal, void, undefined> {
    while (true) {
      const item = await host.inbox.get();
      let end: AiHarnessEnd | null = null;
      let usage = null;
      const out: AiHarnessSignal[] = [];
      if (isItem(item)) {
        if (item.type === "update") {
          out.push(...this.tracked(mapper, mapper.update(item.update)));
        } else if (item.type === "lost") {
          end = failedAcpEnd(AiErrorCode.CliNoResult, item.reason);
        } else if (item.outcome.kind === "stopped") {
          end = endOfStopReason(item.outcome.stopReason);
          usage = item.outcome.usage ?? null;
        } else if (item.outcome.kind === "lost") {
          end = failedAcpEnd(AiErrorCode.CliNoResult, item.outcome.reason);
        } else {
          end = failedAcpEnd(AiErrorCode.CliApiError, item.outcome.message);
        }
      } else {
        host.stash(item as Parameters<AiCliHost["stash"]>[0]);
      }
      const [released, ended] = host.release(mapper);
      mapper.noteStarted(released);
      yield* out;
      yield* released;
      if (ended) return;
      if (end !== null) {
        yield* mapper.finish(end, usage);
        return;
      }
    }
  }

  private tracked(mapper: AcpTurnSignals, signals: AiHarnessSignal[]): AiHarnessSignal[] {
    mapper.noteStarted(signals);
    return signals;
  }

  /** A permission request: the call is made known, read-only restrictions are enforced, a person is asked, and the answer picks an option. */
  private async permission(
    host: AiCliHost,
    mapper: AcpTurnSignals,
    seen: Set<string>,
    params: AcpRequestPermissionParams,
    readOnly: boolean,
  ): Promise<AcpRequestPermissionResult> {
    const call = params.toolCall;
    if (!call || typeof call.toolCallId !== "string") return PERMISSION_CANCELLED;
    const id = call.toolCallId;
    if (!seen.has(id)) {
      seen.add(id);
      host.inbox.put({
        type: "update",
        update: {
          sessionUpdate: AcpSessionUpdateKind.ToolCall,
          toolCallId: id,
          title: call.title ?? "",
          kind: call.kind ?? undefined,
          rawInput: call.rawInput,
        },
      } satisfies Item);
    }
    const toolName = toolNameOfKind(call.kind);
    const input = toolInputOf(call.rawInput, call.title);
    if (readOnly && isBlockedByReadOnly(call.kind, input)) {
      return permissionOutcome(params.options ?? [], false);
    }
    mapper.waitsForPerson.add(id);
    const verdict = await host.approve({
      toolName,
      input,
      toolUseId: id,
    });
    return permissionOutcome(params.options ?? [], verdict.allow);
  }
}

/** Whether a built-in ACP tool call is blocked for a read-only agent (`tools.access: read` or `shell_profile: read_only`). */
function isBlockedByReadOnly(
  kind: AcpToolKind | null | undefined,
  input: Record<string, unknown>,
): boolean {
  if (kind === AcpToolKind.Edit || kind === AcpToolKind.Delete || kind === AcpToolKind.Move) {
    return true;
  }
  if (kind === AcpToolKind.Execute) {
    const lines = commandLinesOf(input);
    if (lines.length === 0) return true;
    return lines.some((line) => classifyCommand(line, { readOnlyGh: true }).risk !== "safe");
  }
  return false;
}

function firstUserText(context: AiAgentContext): string {
  const first = context.turn.messages[0];
  return first !== undefined ? aiMessageSentText(first) : "";
}
