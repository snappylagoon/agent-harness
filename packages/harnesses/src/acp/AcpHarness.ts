import {
  AGHA_MCP_SERVER,
  AiCallErrorKind,
  AiErrorCode,
  AiResolvedTextSettingsSchema,
  HarnessId,
  aiCallError,
  aiReasoningEffortToStandard,
} from "@agent-harness/core/Authoring";
import { adaptReasoningEffort } from "@agent-harness/core/ModelSelection";
import {
  AiCliHost,
  AiTurnOutcome,
  nativeSteer,
  promptImages,
  promptContextResolved,
  AiPermissionMode,
  AiShellProfile,
  AiToolAccess,
  aiPermissionSettingsEffectiveMode,
  classifyCommand,
  commandLinesOf,
  failedEnd,
  aiHarnessCapabilities,
  aiHarnessEnd,
  AiSteerDeliveryUncertainty,
  AiSignalHarness,
  type IAiCliNaming,
  type IAiHarnessServices,
  type IAiSteerDeliveryAttempt,
  type AiSteer,
  type AiHarnessEnd,
  type AiHarnessSignal,
  type AiAgentContext,
  conversationPrompt,
  continuedConversationPrompt,
} from "@agent-harness/agent/Authoring";
import {
  AcpSessionUpdateKind,
  AcpStopReason,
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
  type AcpHostedCall,
  AcpTurnSignals,
  endOfStopReason,
  failedAcpEnd,
  PERMISSION_CANCELLED,
  permissionOutcome,
  toolInputOf,
  readAcpHostedCall,
  toolNameOfKind,
} from "./AcpSignals";
import { canCancel } from "./AcpSession";
import type { AcpDialect } from "./Dialect";
import { documentedHarnessModelLimits } from "../availability/KnownModelLimits";

export type AcpHarnessOptions = {
  readonly dialect: AcpDialect;
  readonly cwd: string;
  readonly command?: readonly string[] | null;
  readonly env?: Readonly<Record<string, string>> | null;
  readonly apiKey?: string | null;
  readonly processEnv?: Readonly<Record<string, string | undefined>>;
  readonly options?: Readonly<Record<string, unknown>> | null;
  readonly cancelTimeoutMs?: number;
  readonly model?: string | null;
  readonly nativeModel?: boolean;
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

function updateMessageId(update: AcpSessionUpdate): string | null {
  const found = (update as { messageId?: unknown }).messageId;
  return typeof found === "string" && found !== "" ? found : null;
}

export interface AntigravityPermissions {
  readonly modeId: "default" | "auto";
  readonly skipPermissions: boolean;
}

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

  resumeNote: string | null = null;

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
    const isAntigravity = dialect.harness === HarnessId.Antigravity;
    const hostedCall: AcpHostedCall = (kind, input) => readAcpHostedCall(kind, input, (name) => host.offers(name));
    let mapper = new AcpTurnSignals({ turnId, address: context.settings.modelId, hostedCall });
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
      onPermission: (params) => this.permission(host, mapper, seen, params, readOnly, hostedCall),
      onTurnLost: (reason) => host.inbox.put({ type: "lost", reason } satisfies Item),
    };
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
      mapper.harnessSessionId = opened.sessionId;
      this.resumeNote = opened.resumeNote;
      if (antigravityPermissions !== null) {
        await client.setMode(antigravityPermissions.modeId);
      }
      const model = this.selectedModel;
      const limits = model !== null && model !== "" && await client.setConfigOption("model", model)
        ? documentedHarnessModelLimits(model)
        : undefined;
      if (this.selectedThoughtLevel !== null && this.selectedThoughtLevel !== "") {
        await client.setConfigOption("thought_level", this.selectedThoughtLevel);
      }
      const supportsImages = opened.agent.agentCapabilities?.promptCapabilities?.image === true;
      const resolved = await promptContextResolved(context, step.files, supportsImages);
      const text = opened.resumed ? continuedConversationPrompt(resolved) : conversationPrompt(resolved, limits);
      const pending: AiSteer[] = [];
      const active = client;
      let next = { text, images: supportsImages ? promptImages(resolved) : [] };
      const staleMessageIds = new Set<string>();
      let attemptMessageIds = new Set<string>();
      let cancelledTurn: string | null = null;
      let activeSteer: AiSteer | null = null;
      let activeAttempt: IAiSteerDeliveryAttempt | null = null;
      let acknowledgedSteer: AiSteer | null = null;
      const requestCancel = (): void => {
        if (!canCancel(active.state)) return;
        cancelledTurn = this.turnId;
        active.cancel(this.turnId);
      };
      const holdActive = async (cause: AiSteerDeliveryUncertainty): Promise<void> => {
        if (activeAttempt !== null) await activeAttempt.uncertain(cause);
      };
      const settleOutcome = async (outcome: AcpPromptOutcome): Promise<void> => {
        if (activeSteer === null) return;
        if (outcome.kind === "lost") {
          await holdActive(AiSteerDeliveryUncertainty.TerminalExit);
          return;
        }
        if (outcome.kind === "failed") {
          await holdActive(AiSteerDeliveryUncertainty.AmbiguousWrite);
          return;
        }
        if (outcome.stopReason === AcpStopReason.Refusal || outcome.stopReason === AcpStopReason.Cancelled) {
          await holdActive(AiSteerDeliveryUncertainty.AmbiguousWrite);
          return;
        }
        if (activeAttempt !== null) {
          const accepted = await activeAttempt.accept();
          if (!accepted) {
            await activeAttempt.uncertain(AiSteerDeliveryUncertainty.TerminalExit);
            return;
          }
        }
        step.steering?.acknowledge(activeSteer);
        acknowledgedSteer = activeSteer;
      };
      const settleTurnLost = async (): Promise<void> => {
        if (activeSteer !== null) await holdActive(AiSteerDeliveryUncertainty.TerminalExit);
      };
      // ACP allows only one prompt at a time. Wait for the actual stop before continuing.
      const unsubscribe = step.steering?.observe((steer) => {
        pending.push(steer);
        if (steer.interrupt) requestCancel();
      });
      let firstPrompt = true;
      try {
        while (true) {
          if (step.cancellation.requested !== null) {
            if (activeAttempt !== null) {
              await activeAttempt.release();
              activeAttempt = null;
              activeSteer = null;
            }
            yield aiHarnessEnd(AiTurnOutcome.Canceled, { reason: step.cancellation.requested });
            return;
          }
          cancelledTurn = null;
          attemptMessageIds = new Set<string>();
          void active.prompt(this.turnId, next.text, next.images).then((outcome) => host.inbox.put({ type: "outcome", outcome } satisfies Item));
          if (firstPrompt && pending.some((steer) => steer.interrupt)) requestCancel();
          firstPrompt = false;
          let end: AiHarnessEnd | undefined;
          for await (const signal of this.read(host, mapper, settleOutcome, settleTurnLost, staleMessageIds, attemptMessageIds)) {
            if (signal.signal === "harness_end") end = signal;
            else yield signal;
          }
          if (!end) return;
          for (const id of attemptMessageIds) staleMessageIds.add(id);
          const currentSteer = activeSteer;
          const held = currentSteer !== null && acknowledgedSteer !== currentSteer;
          activeSteer = null;
          activeAttempt = null;
          acknowledgedSteer = null;
          if (step.cancellation.requested !== null) {
            yield aiHarnessEnd(AiTurnOutcome.Canceled, { reason: step.cancellation.requested });
            return;
          }
          const interrupted = end.status === AiTurnOutcome.Canceled && cancelledTurn === this.turnId;
          if (!pending.length || held || (end.status !== AiTurnOutcome.Completed && !interrupted)) {
            yield end;
            return;
          }
          const head = pending[0];
          if (head === undefined) {
            yield end;
            return;
          }
          const converted = await nativeSteer(context, head.message, step, supportsImages);
          if (step.cancellation.requested !== null) {
            yield aiHarnessEnd(AiTurnOutcome.Canceled, { reason: step.cancellation.requested });
            return;
          }
          let attempt: IAiSteerDeliveryAttempt | null = null;
          if (step.steerDelivery !== undefined && step.steerDelivery !== null) {
            attempt = await step.steerDelivery.reserve(head);
            if (step.cancellation.requested !== null) {
              if (attempt !== null) await attempt.release();
              yield aiHarnessEnd(AiTurnOutcome.Canceled, { reason: step.cancellation.requested });
              return;
            }
            if (attempt === null) {
              yield end;
              return;
            }
            const written = await attempt.beginWrite();
            if (step.cancellation.requested !== null) {
              await attempt.release();
              yield aiHarnessEnd(AiTurnOutcome.Canceled, { reason: step.cancellation.requested });
              return;
            }
            if (!written) {
              await attempt.release();
              yield end;
              return;
            }
          }
          pending.shift();
          activeSteer = head;
          activeAttempt = attempt;
          next = converted;
          this.turnId = step.ids();
          mapper = new AcpTurnSignals({ turnId: this.turnId, address: context.settings.modelId, hostedCall });
          mapper.harnessSessionId = opened.sessionId;
          seen.clear();
        }
      } finally {
        unsubscribe?.();
      }
    } finally {
      this.client = null;
      if (client !== null) {
        await client.close("the turn ended");
      }
      await host.aclose();
    }
  }

  private async *read(
    host: AiCliHost,
    mapper: AcpTurnSignals,
    settleOutcome: (outcome: AcpPromptOutcome) => Promise<void>,
    settleTurnLost: () => Promise<void>,
    staleMessageIds: ReadonlySet<string>,
    attemptMessageIds: Set<string>,
  ): AsyncGenerator<AiHarnessSignal, void, undefined> {
    while (true) {
      const item = await host.inbox.get();
      let end: AiHarnessEnd | null = null;
      let usage = null;
      const out: AiHarnessSignal[] = [];
      if (isItem(item)) {
        if (item.type === "update") {
          const messageId = updateMessageId(item.update);
          if (messageId === null || !staleMessageIds.has(messageId)) {
            if (messageId !== null) attemptMessageIds.add(messageId);
            out.push(...this.tracked(mapper, mapper.update(item.update)));
          }
        } else if (item.type === "lost") {
          await settleTurnLost();
          end = failedAcpEnd(AiErrorCode.CliNoResult, item.reason);
        } else if (item.outcome.kind === "stopped") {
          await settleOutcome(item.outcome);
          end = endOfStopReason(item.outcome.stopReason);
          usage = item.outcome.usage ?? null;
        } else if (item.outcome.kind === "lost") {
          await settleOutcome(item.outcome);
          end = failedAcpEnd(AiErrorCode.CliNoResult, item.outcome.reason);
        } else {
          await settleOutcome(item.outcome);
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

  private async permission(
    host: AiCliHost,
    mapper: AcpTurnSignals,
    seen: Set<string>,
    params: AcpRequestPermissionParams,
    readOnly: boolean,
    hostedCall: AcpHostedCall,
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
    const hosted = hostedCall(call.kind, call.rawInput);
    const { name, input } = hosted ?? { name: toolNameOfKind(call.kind), input: toolInputOf(call.rawInput, call.title) };
    if (readOnly && hosted === null && isBlockedByReadOnly(call.kind, input)) {
      return permissionOutcome(params.options ?? [], false);
    }
    if (hosted !== null && host.starts(name)) {
      return permissionOutcome(params.options ?? [], true);
    }
    mapper.waitsForPerson.add(id);
    const verdict = await host.approve({
      toolName: name,
      input,
      toolUseId: id,
    });
    return permissionOutcome(params.options ?? [], verdict.allow);
  }
}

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
