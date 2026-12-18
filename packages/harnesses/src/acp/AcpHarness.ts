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
  AiHost,
  AiPermissionMode,
  aiPermissionSettingsEffectiveMode,
  failedEnd,
  aiHarnessCapabilities,
  AiSignalHarness,
  type IAiHarnessServices,
  type AiHarnessEnd,
  type AiHarnessSignal,
  type AiAgentContext,
  conversationPrompt,
} from "@agent-harness/agent";
import {
  AcpSessionUpdateKind,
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

const IDENTITY_NAMING = { cliTool: (tool: string): string => tool, plain: (tool: string): string => tool };

function isItem(value: unknown): value is Item {
  return typeof value === "object" && value !== null && "type" in value;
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

  private host: AiHost | null = null;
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
    const host = new AiHost(IDENTITY_NAMING, step, ACP_TOOL_NAMES, { context });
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
    const handlers: AcpClientHandlers = {
      onUpdate: (update) => {
        if (update.sessionUpdate === AcpSessionUpdateKind.ToolCall || update.sessionUpdate === AcpSessionUpdateKind.ToolCallUpdate) {
          seen.add(update.toolCallId);
        }
        host.inbox.put({ type: "update", update } satisfies Item);
      },
      onPermission: (params) => this.permission(host, mapper, seen, params),
      onTurnLost: (reason) => host.inbox.put({ type: "lost", reason } satisfies Item),
    };
    const permissionMode = step.permissions ? aiPermissionSettingsEffectiveMode(step.permissions) : AiPermissionMode.Manual;
    const isAntigravity = dialect.harness === HarnessId.Antigravity;
    const skipPermissions = isAntigravity && (permissionMode === AiPermissionMode.Bypass || permissionMode === AiPermissionMode.Autonomous);
    const activeDialect = skipPermissions && !dialect.argv.includes("--dangerously-skip-permissions")
      ? { ...dialect, argv: [...dialect.argv, "--dangerously-skip-permissions"] }
      : dialect;
    const clientOptions: AcpClientOptions = {
      dialect: activeDialect,
      cwd: this.config.cwd,
      handlers,
      cancelTimeoutMs: this.config.cancelTimeoutMs,
    };
    const parentEnv = this.config.processEnv ?? process.env;
    const client =
      this.config.clientFactory?.(clientOptions) ??
      AcpClient.start({
        ...clientOptions,
        command: this.config.command ?? null,
        env: acpChildEnv(this.config.env ?? dialect.env(parentEnv, this.config.apiKey ?? null), parentEnv),
      });
    this.client = client;
    try {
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
      if (isAntigravity) {
        const agyMode = permissionMode === AiPermissionMode.Manual ? "default" : "auto";
        await client.setMode(agyMode);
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
      await client.close("the turn ended");
    }
  }

  private async *read(host: AiHost, mapper: AcpTurnSignals): AsyncGenerator<AiHarnessSignal, void, undefined> {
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
        host.stash(item as Parameters<AiHost["stash"]>[0]);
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

  /** A permission request: the call is made known, a person is asked, and the answer picks an option. */
  private async permission(
    host: AiHost,
    mapper: AcpTurnSignals,
    seen: Set<string>,
    params: AcpRequestPermissionParams,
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
    mapper.waitsForPerson.add(id);
    const verdict = await host.approve({
      toolName: toolNameOfKind(call.kind),
      input: toolInputOf(call.rawInput, call.title),
      toolUseId: id,
    });
    return permissionOutcome(params.options ?? [], verdict.allow);
  }
}

function firstUserText(context: AiAgentContext): string {
  const first = context.turn.messages[0];
  return first !== undefined ? aiMessageSentText(first) : "";
}
