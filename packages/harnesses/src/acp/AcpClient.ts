import {
  AcpAgentMethod,
  AcpAgentNotification,
  AcpClientMethod,
  AcpClientNotification,
  AcpClosedError,
  AcpConnection,
  AcpRpcError,
  AcpStopReason,
  JsonRpcErrorCode,
  parseAcpSessionUpdate,
  type AcpAuthenticateParams,
  type AcpDuplex,
  type AcpInitializeResult,
  type AcpLoadSessionParams,
  type AcpMcpServer,
  type AcpNewSessionParams,
  type AcpNewSessionResult,
  type AcpPromptParams,
  type AcpPromptResult,
  type AcpRequestPermissionParams,
  type AcpRequestPermissionResult,
  AcpSessionUpdateKind,
  type AcpSessionUpdate,
} from "@agent-harness/acp";
import { AiErrorCode, AiUsageSchema, type AiUsage } from "@agent-harness/core/Authoring";
import { spawnAcpProcess, type AcpProcess } from "./AcpProcess";
import {
  AcpEffectKind,
  AcpSessionEventKind,
  AcpSessionPhase,
  INITIAL_ACP_SESSION,
  canCancel,
  reduceAcpSession,
  type AcpEffect,
  type AcpSessionEvent,
  type AcpSessionState,
} from "./AcpSession";
import { PERMISSION_CANCELLED } from "./AcpSignals";
import type { AcpDialect } from "./Dialect";

export const DEFAULT_CANCEL_TIMEOUT_MS = 10_000;
export const DEFAULT_INITIALIZE_TIMEOUT_MS = 30_000;

export class AcpStartError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "AcpStartError";
  }
}

export interface AcpClientHandlers {
  onUpdate(update: AcpSessionUpdate, turnId: string): void;
  onPermission(params: AcpRequestPermissionParams, turnId: string): Promise<AcpRequestPermissionResult>;
  onTurnLost(reason: string): void;
}

export interface AcpClientOptions {
  readonly dialect: AcpDialect;
  readonly cwd: string;
  readonly handlers: AcpClientHandlers;
  readonly mcpServers?: readonly AcpMcpServer[];
  readonly cancelTimeoutMs?: number;
  readonly initializeTimeoutMs?: number;
}

export interface AcpOpened {
  readonly sessionId: string;
  readonly resumed: boolean;
  readonly resumeNote: string | null;
  readonly agent: AcpInitializeResult;
}

export type AcpPromptOutcome =
  | { readonly kind: "stopped"; readonly stopReason: AcpStopReason; readonly usage?: AiUsage | null }
  | { readonly kind: "lost"; readonly reason: string }
  | { readonly kind: "failed"; readonly message: string };

const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.round(v) : 0);

export function usageOfAcpResult(result: unknown): AiUsage | null {
  if (typeof result !== "object" || result === null || Array.isArray(result)) return null;
  const r = result as Record<string, unknown>;
  const meta = typeof r._meta === "object" && r._meta !== null && !Array.isArray(r._meta) ? (r._meta as Record<string, unknown>) : null;
  const raw = (typeof r.usage === "object" && r.usage !== null && !Array.isArray(r.usage) ? r.usage : meta?.usage) as Record<string, unknown> | undefined;
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const inputTokens = num(raw.inputTokens ?? raw.input_tokens);
  const outputTokens = num(raw.outputTokens ?? raw.output_tokens);
  const cacheReadTokens = num(raw.cachedReadTokens ?? raw.cacheReadTokens ?? raw.cache_read_tokens ?? raw.cacheReadInputTokens);
  const cacheWriteTokens = num(raw.cachedWriteTokens ?? raw.cacheCreationTokens ?? raw.cacheWriteTokens ?? raw.cache_write_tokens);
  const reasoningTokens = num(raw.thoughtTokens ?? raw.reasoningTokens ?? raw.reasoning_tokens);
  if (inputTokens === 0 && outputTokens === 0 && cacheReadTokens === 0 && cacheWriteTokens === 0 && reasoningTokens === 0) {
    return null;
  }
  return AiUsageSchema.parse({ inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, reasoningTokens });
}

export class AcpClient {
  private session: AcpSessionState = INITIAL_ACP_SESSION;
  private readonly connection: AcpConnection;
  private turnId = "";
  private cancelTimer: ReturnType<typeof setTimeout> | null = null;
  private initialized: AcpInitializeResult | null = null;
  private sessionConfigOptions: readonly unknown[] = [];

  get configOptions(): readonly unknown[] {
    return this.sessionConfigOptions;
  }

  private constructor(
    private readonly options: AcpClientOptions,
    duplex: AcpDuplex,
    private readonly process: AcpProcess | null,
  ) {
    this.connection = new AcpConnection(duplex, { onClosed: (reason) => this.dispatch({ kind: AcpSessionEventKind.ProcessExit, reason }) });
    this.connection.onNotification(AcpClientNotification.SessionUpdate, (params) => this.receiveUpdate(params));
    this.connection.onRequest(AcpClientMethod.SessionRequestPermission, (params) => this.receivePermission(params));
    for (const method of [
      AcpClientMethod.FsReadTextFile,
      AcpClientMethod.FsWriteTextFile,
      AcpClientMethod.TerminalCreate,
      AcpClientMethod.TerminalOutput,
      AcpClientMethod.TerminalWaitForExit,
      AcpClientMethod.TerminalKill,
      AcpClientMethod.TerminalRelease,
    ]) {
      this.connection.onRequest(method, () => {
        throw new AcpRpcError(JsonRpcErrorCode.MethodNotFound, `method not found: ${method} (agha does not offer it)`);
      });
    }
    process?.onExit((description) => this.dispatch({ kind: AcpSessionEventKind.ProcessExit, reason: description }));
  }

  static start(options: AcpClientOptions & { command?: readonly string[] | null; env: Readonly<Record<string, string>> }): AcpClient {
    const executable = options.command ?? [options.dialect.executable];
    const proc = spawnAcpProcess({ argv: [...executable, ...options.dialect.argv], cwd: options.cwd, env: options.env });
    return new AcpClient(options, proc.duplex, proc);
  }

  static over(duplex: AcpDuplex, options: AcpClientOptions): AcpClient {
    return new AcpClient(options, duplex, null);
  }

  get state(): AcpSessionState {
    return this.session;
  }

  stderr(): string {
    return this.process?.stderr() ?? "";
  }

  get agent(): AcpInitializeResult | null {
    return this.initialized;
  }


  private dispatch(event: AcpSessionEvent): AcpEffect {
    const { state, effect } = reduceAcpSession(this.session, event);
    this.session = state;
    switch (effect.kind) {
      case AcpEffectKind.SendCancel:
        if (state.phase === AcpSessionPhase.Prompting) {
          this.connection.notify(AcpAgentNotification.SessionCancel, { sessionId: state.sessionId });
        }
        break;
      case AcpEffectKind.TurnLost:
        this.clearCancelTimer();
        this.options.handlers.onTurnLost(this.describeExit(effect.reason));
        break;
      case AcpEffectKind.KillProcess:
        this.clearCancelTimer();
        this.connection.close("the agent was stopped");
        void this.process?.kill();
        break;
      case AcpEffectKind.TurnEnded:
        this.clearCancelTimer();
        break;
      default:
        break;
    }
    return effect;
  }

  private describeExit(reason: string): string {
    const tail = this.stderr();
    return tail === "" ? reason : `${reason}: ${tail}`;
  }

  private clearCancelTimer(): void {
    if (this.cancelTimer !== null) clearTimeout(this.cancelTimer);
    this.cancelTimer = null;
  }


  private receiveUpdate(params: unknown): void {
    const parsed = parseAcpSessionUpdate(params);
    if (parsed === undefined) return;
    const current = this.session;
    if ((current.phase === AcpSessionPhase.Idle || current.phase === AcpSessionPhase.Prompting) &&
        parsed.sessionId === current.sessionId && parsed.update.sessionUpdate === AcpSessionUpdateKind.ConfigOptionUpdate) {
      this.sessionConfigOptions = parsed.update.configOptions;
    }
    if (current.phase !== AcpSessionPhase.Prompting || parsed.sessionId !== current.sessionId) return;
    const turnId = this.turnId;
    const effect = this.dispatch({ kind: AcpSessionEventKind.Update, turnId });
    if (effect.kind === AcpEffectKind.EmitUpdate) this.options.handlers.onUpdate(parsed.update, turnId);
  }

  private async receivePermission(params: unknown): Promise<AcpRequestPermissionResult> {
    const effect = this.dispatch({ kind: AcpSessionEventKind.PermissionRequest, turnId: this.turnId });
    if (effect.kind !== AcpEffectKind.AskPermission) return PERMISSION_CANCELLED;
    return await this.options.handlers.onPermission(params as AcpRequestPermissionParams, this.turnId);
  }


  async open(resumeId: string | null = null): Promise<AcpOpened> {
    const { dialect } = this.options;
    this.dispatch({ kind: AcpSessionEventKind.Spawned });
    try {
      const init = await this.connection.request<AcpInitializeResult>(AcpAgentMethod.Initialize, dialect.initializeParams(), {
        signal: AbortSignal.timeout(this.options.initializeTimeoutMs ?? DEFAULT_INITIALIZE_TIMEOUT_MS),
      });
      this.initialized = init;
      this.dispatch({ kind: AcpSessionEventKind.InitializeOk });
      const refused = dialect.versionGate(init);
      if (refused !== null) throw new AcpStartError(AiErrorCode.CliApiError, refused);

      await this.authenticate(init);

      const cwd = this.options.cwd;
      let sessionId: string;
      let configOptions: unknown[] | null | undefined;
      let resumed = false;
      let resumeNote: string | null = null;
      const mcpServers = [...(this.options.mcpServers ?? [])];
      if (resumeId !== null && init.agentCapabilities?.loadSession === true) {
        const load: AcpLoadSessionParams = { sessionId: resumeId, cwd, mcpServers };
        try {
          configOptions = (await this.connection.request<AcpNewSessionResult | null>(AcpAgentMethod.SessionLoad, load))?.configOptions;
          sessionId = resumeId;
          resumed = true;
        } catch (error) {
          if (!(error instanceof AcpRpcError) || (error.code !== JsonRpcErrorCode.InvalidParams && error.code !== JsonRpcErrorCode.MethodNotFound)) throw error;
          resumeNote = `${dialect.displayName} could not load the native session; a new session was started`;
          const result = await this.connection.request<AcpNewSessionResult>(AcpAgentMethod.SessionNew, { cwd, mcpServers });
          sessionId = result.sessionId;
          configOptions = result.configOptions;
        }
      } else {
        if (resumeId !== null) {
          resumeNote = `${dialect.displayName} does not advertise session/load: resume is unsupported, a new session was started`;
        }
        const params: AcpNewSessionParams = { cwd, mcpServers };
        const result = await this.connection.request<AcpNewSessionResult>(AcpAgentMethod.SessionNew, params);
        sessionId = result.sessionId;
        configOptions = result.configOptions;
      }
      this.dispatch({ kind: AcpSessionEventKind.SessionReady, sessionId });
      this.reportOptions(configOptions);
      return { sessionId, resumed, resumeNote, agent: init };
    } catch (error) {
      const failure = this.startFailure(error);
      this.dispatch({ kind: AcpSessionEventKind.CloseRequested, reason: failure.message });
      throw failure;
    }
  }

  private async authenticate(init: AcpInitializeResult): Promise<void> {
    const method = this.options.dialect.authenticateMethodId;
    const offered = init.authMethods ?? [];
    if (method === null || offered.length === 0) {
      this.dispatch({ kind: AcpSessionEventKind.AuthenticateOk });
      return;
    }
    if (!offered.some((m) => m.id === method)) {
      const message = `${this.options.dialect.displayName} offers no sign-in method '${method}' (it offers: ${offered.map((m) => m.id).join(", ")}): sign in with its own login first`;
      this.dispatch({ kind: AcpSessionEventKind.AuthenticateRefused, message });
      throw new AcpStartError(AiErrorCode.AuthRequired, message);
    }
    try {
      const params: AcpAuthenticateParams = { methodId: method };
      await this.connection.request(AcpAgentMethod.Authenticate, params);
    } catch (error) {
      if (error instanceof AcpRpcError) {
        const message = `${this.options.dialect.displayName} refused the sign-in (${error.message}): sign in with its own login`;
        this.dispatch({ kind: AcpSessionEventKind.AuthenticateRefused, message });
        throw new AcpStartError(AiErrorCode.AuthRequired, message);
      }
      throw error;
    }
    this.dispatch({ kind: AcpSessionEventKind.AuthenticateOk });
  }

  private startFailure(error: unknown): AcpStartError {
    if (error instanceof AcpStartError) return error;
    const tail = this.stderr();
    const suffix = tail === "" ? "" : `: ${tail}`;
    if (error instanceof AcpClosedError) {
      return new AcpStartError(AiErrorCode.CliNoResult, `the agent ended before it was ready (${error.reason})${suffix}`);
    }
    const message = error instanceof Error ? error.message : String(error);
    return new AcpStartError(AiErrorCode.CliApiError, `the agent failed to start: ${message}${suffix}`);
  }

  async setMode(modeId: string): Promise<void> {
    const current = this.session;
    if (current.phase !== AcpSessionPhase.Idle) return;
    try {
      await this.connection.request(AcpAgentMethod.SessionSetMode, {
        sessionId: current.sessionId,
        modeId,
      });
    } catch {
    }
  }

  private reportOptions(configOptions: unknown): void {
    this.sessionConfigOptions = Array.isArray(configOptions) ? configOptions : [];
    if (Array.isArray(configOptions) && configOptions.length) {
      this.options.handlers.onUpdate({ sessionUpdate: AcpSessionUpdateKind.ConfigOptionUpdate, configOptions }, this.turnId);
    }
  }

  /** Strict callers require a full response confirming the exact selected value. RPC failures propagate. */
  async requireConfigOption(configId: string, value: string): Promise<void> {
    const current = this.session;
    if (current.phase !== AcpSessionPhase.Idle) throw new Error("ACP config selection requires an idle session");
    const result = await this.connection.request<{ configOptions?: unknown[] } | null>(AcpAgentMethod.SessionSetConfigOption, {
      sessionId: current.sessionId, configId, value,
    }, { signal: AbortSignal.timeout(this.options.initializeTimeoutMs ?? DEFAULT_INITIALIZE_TIMEOUT_MS) });
    this.reportOptions(result?.configOptions);
    const confirmed = this.sessionConfigOptions.some(raw => {
      if (typeof raw !== "object" || raw === null) return false;
      const option = raw as { id?: unknown; currentValue?: unknown };
      return option.id === configId && option.currentValue === value;
    });
    if (!confirmed) throw new Error("ACP did not confirm '" + configId + "' = '" + value + "'");
  }

  async setConfigOption(configId: string, value: string): Promise<boolean> {
    const current = this.session;
    if (current.phase !== AcpSessionPhase.Idle) return false;
    try {
      const result = await this.connection.request<{ configOptions?: unknown[] } | null>(AcpAgentMethod.SessionSetConfigOption, {
        sessionId: current.sessionId,
        configId,
        value,
      });
      this.reportOptions(result?.configOptions);
      return true;
    } catch {
      return false;
    }
  }

  async prompt(turnId: string, text: string, images: readonly { mimeType: string; data: string }[] = []): Promise<AcpPromptOutcome> {
    const before = this.session;
    if (before.phase !== AcpSessionPhase.Idle) {
      return { kind: "failed", message: `the session cannot take a prompt now (${before.phase})` };
    }
    this.turnId = turnId;
    this.dispatch({ kind: AcpSessionEventKind.TurnStart, turnId });
    const params: AcpPromptParams = { sessionId: before.sessionId, prompt: [{ type: "text", text }, ...images.map(image => ({ type: "image" as const, ...image }))] };
    try {
      const result = await this.connection.request<AcpPromptResult>(AcpAgentMethod.SessionPrompt, params);
      const stopReason = result.stopReason;
      const wasCancelling = this.session.phase === AcpSessionPhase.Prompting && this.session.cancelRequested;
      if (stopReason === AcpStopReason.Cancelled && wasCancelling) {
        this.dispatch({ kind: AcpSessionEventKind.CancelConfirmed, turnId });
      } else {
        this.dispatch({ kind: AcpSessionEventKind.StopReason, turnId, stopReason });
      }
      const usage = usageOfAcpResult(result);
      return { kind: "stopped", stopReason, ...(usage === null ? {} : { usage }) };
    } catch (error) {
      if (error instanceof AcpClosedError) return { kind: "lost", reason: this.describeExit(error.reason) };
      const message = error instanceof Error ? error.message : String(error);
      this.dispatch({ kind: AcpSessionEventKind.CloseRequested, reason: message });
      return { kind: "failed", message };
    }
  }

  cancel(turnId: string): void {
    if (!canCancel(this.session)) return;
    const effect = this.dispatch({ kind: AcpSessionEventKind.CancelRequested, turnId });
    if (effect.kind !== AcpEffectKind.SendCancel) return;
    this.cancelTimer = setTimeout(
      () => this.dispatch({ kind: AcpSessionEventKind.CancelTimeout, turnId }),
      this.options.cancelTimeoutMs ?? DEFAULT_CANCEL_TIMEOUT_MS,
    );
  }

  async close(reason = "closed by the harness"): Promise<void> {
    this.dispatch({ kind: AcpSessionEventKind.CloseRequested, reason });
    this.connection.close(reason);
    await this.process?.kill();
  }
}
