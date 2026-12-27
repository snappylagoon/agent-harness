import { CODEX_INPUT_CHARACTERS } from "@agent-harness/core";
import { spawn } from "node:child_process";
import { resolve } from "node:path";

import { AcpConnection, AcpDiagnosticKind, AcpRpcError, JsonRpcErrorCode, acpDuplexFromNodeStreams } from "@agent-harness/acp";
import { CliHarness } from "@agent-harness/agent/harness/cli/Harness";
import type { CliHarnessOptions } from "@agent-harness/agent/harness/cli/Harness";
import { aiCliExit, stopProcess } from "@agent-harness/agent/harness/cli/Process";
import { nativeSteer, promptImages, type AiAgentContext, AiPermissionMode, AiShellProfile, AiSteerDeliveryUncertainty, AiToolAccess, aiPermissionSettingsEffectiveMode, launchable, aiHarnessCapabilities, type AiHarnessCapabilities, type IAiHarnessServices, type IAiSteerDeliveryAttempt } from "@agent-harness/agent";
import type { AsyncQueue } from "@agent-harness/agent/harness/Queue";

import { approvalReplyOf, approvalRequestOf } from "./Approvals";
import { CodexBinding, codexPermissionsFor } from "./Binding";
import { codexQuotaIdentity, discoverCodexModels, hasChatGptAccount, parseCodexAccountUsage, type CodexAccountUsage, type CodexQuotaObserver } from "./Account";
import { CodexModelRouteKind, nativeCodexModelId, type CodexModelRoute } from "./Protocol";
import { AiResolvedTextSettingsSchema, aiCallError, AiCallErrorKind, AiErrorCode, aiReasoningEffortToStandard } from "@agent-harness/core";
import { adaptReasoningEffort } from "@agent-harness/core/ModelSelection";
import {
  CODEX_CLIENT,
  CodexApprovalPolicy,
  CodexApprovalRequest,
  CodexMethod,
  CodexNotification,
  CodexQuietNotification,
  CodexTurnStatus,
} from "./Protocol";
import { CodexEventKind, IDLE, isInFlight, reduceTurn, CodexPhase } from "./Turn";
import type { CodexTurnEvent, CodexTurnState } from "./Turn";

export const CODEX_CAPABILITIES: AiHarnessCapabilities = aiHarnessCapabilities({
  approvals: "hold",
  needs: new Set(["cli", "filesystem"]),
});

const INTERRUPT_GRACE_MS = 5_000;
const STEER_SETTLE_MS = 2_000;
const WATCH_MS = 250;
const STDERR_LIMIT = 16_000;

/** JSON-RPC rejections that prove a turn/steer request was not consumed by the app-server. */
const UNUSED_STEER_REJECTIONS: ReadonlySet<number> = new Set<number>([
  JsonRpcErrorCode.ParseError,
  JsonRpcErrorCode.InvalidRequest,
  JsonRpcErrorCode.MethodNotFound,
  JsonRpcErrorCode.InvalidParams,
]);

function provesUnusedSteerRejection(error: unknown): boolean {
  return error instanceof AcpRpcError && UNUSED_STEER_REJECTIONS.has(error.code);
}

type Row = Record<string, unknown>;

function rowOf(value: unknown): Row {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Row) : {};
}

function codexInput(text: string, images: ReturnType<typeof promptImages>) {
  return [{ type: "text", text }, ...images.map(({ mimeType, data }) => ({ type: "image", url: "data:" + mimeType + ";base64," + data }))];
}

class Halt extends Error {
  constructor(readonly reason: "exited" | "aborted" | "deadline") {
    super(`halted: ${reason}`);
  }
}

export class CodexAppServerHarness extends CliHarness {
  override capabilities = CODEX_CAPABILITIES;

  private readonly codex: CodexBinding;
  private accountModel: string | null = null;
  private accountEffort: string | null = null;
  private permissionMode: AiPermissionMode = AiPermissionMode.Manual;
  private readOnly = false;
  private quotaObserver: CodexQuotaObserver | undefined;

  constructor(config: CliHarnessOptions, binding: CodexBinding = new CodexBinding()) {
    super(binding, config);
    this.codex = binding;
    const route = this.options.codexRoute as CodexModelRoute | undefined;
    if (route?.kind === CodexModelRouteKind.Account) this.accountModel = route.modelId;
  }

  observeAccountUsage(observer: CodexQuotaObserver): void {
    this.quotaObserver = observer;
  }

  async textSettings(model: string, values: Readonly<Record<string, unknown>>) {
    const route = this.options.codexRoute as CodexModelRoute | undefined;
    if (route?.kind !== CodexModelRouteKind.Account) return null;
    this.accountModel = nativeCodexModelId(model) ?? route.modelId;
    const result = AiResolvedTextSettingsSchema.safeParse({ modelId: this.accountModel ?? model, maxOutputTokens: 8192, ...values });
    this.accountEffort = null;
    if (!result.success) return aiCallError({ kind: AiCallErrorKind.Request, code: AiErrorCode.InvalidRequest, message: "Invalid Codex account turn settings", retryable: false });
    if (result.data.reasoning !== undefined) {
      const models = await discoverCodexModels({ command: this.command, env: this.env });
      const capabilities = models.find(item => item.id === this.accountModel)?.reasoning;
      const effort = adaptReasoningEffort(result.data.reasoning, capabilities ?? {});
      if (effort === undefined) return aiCallError({ kind: AiCallErrorKind.Request, code: AiErrorCode.InvalidRequest, message: "The selected Codex model does not advertise support for this reasoning choice", retryable: false });
      this.accountEffort = aiReasoningEffortToStandard(effort);
    }
    return result.data;
  }

  protected override builtinsFor(step: IAiHarnessServices): string[] {
    this.permissionMode = step.permissions ? aiPermissionSettingsEffectiveMode(step.permissions) : AiPermissionMode.Manual;
    this.readOnly = step.toolAccess === AiToolAccess.Read || step.permissions?.shellProfile === AiShellProfile.ReadOnly;
    const named = super.builtinsFor(step);
    return step.approver === null ? named : [...new Set([...named, ...this.codex.codingTools])];
  }

  protected override async pump(
    argv: readonly string[],
    env: Readonly<Record<string, string>>,
    prompt: string | null,
    inbox: AsyncQueue<unknown>,
    deadline: number | null,
    held: () => number,
    signal: AbortSignal,
    context: AiAgentContext,
    step: IAiHarnessServices,
  ): Promise<void> {
    try {
      await this.session(argv, env, prompt ?? "", inbox, deadline, held, signal, context, step);
    } catch (error) {
      const name = error instanceof Error ? error.name : "Error";
      const message = error instanceof Error ? error.message : String(error);
      if (!signal.aborted) {
        inbox.put(aiCliExit(null, `${name}: ${message}`));
      }
    }
  }

  private async session(
    argv: readonly string[],
    env: Readonly<Record<string, string>>,
    prompt: string,
    inbox: AsyncQueue<unknown>,
    deadline: number | null,
    held: () => number,
    signal: AbortSignal,
    context: AiAgentContext,
    step: IAiHarnessServices,
  ): Promise<void> {
    const [given, ...rest] = argv;
    if (given === undefined) {
      throw new Error("the app-server needs a command");
    }
    const { command, args } = launchable(given, rest);
    const child = spawn(command, [...args], {
      cwd: this.cwd,
      env: { ...env },
      stdio: ["pipe", "pipe", "pipe"],
      detached: process.platform !== "win32",
      windowsHide: true,
    });
    let exited = false;
    let exitCode: number | null = null;
    let spawnError: Error | null = null;
    let stderr = "";
    child.stderr?.on("data", (chunk: Uint8Array) => {
      stderr = (stderr + Buffer.from(chunk).toString("utf-8")).slice(-STDERR_LIMIT);
    });
    child.stdin?.on("error", () => {
    });
    let wakeExit: () => void = () => undefined;
    const exitedPromise = new Promise<void>((resolve) => {
      wakeExit = resolve;
    });
    child.on("exit", (code) => {
      exited = true;
      exitCode = code;
      wakeExit();
    });
    child.on("error", (error) => {
      spawnError = error;
      exited = true;
      wakeExit();
    });

    let state: CodexTurnState = IDLE;
    const move = (event: CodexTurnEvent): void => {
      state = reduceTurn(state, event);
    };
    let turnDone: () => void = () => undefined;
    const turnDonePromise = new Promise<void>((resolve) => {
      turnDone = resolve;
    });

    const began = Date.now();
    const timeLeft = (): number | null =>
      deadline === null ? null : began + (deadline + held()) * 1000 - Date.now();
    let timer: ReturnType<typeof setInterval> | null = null;
    const watch = new Promise<Halt["reason"]>((resolve) => {
      void exitedPromise.then(() => resolve("exited"));
      if (signal.aborted) resolve("aborted");
      signal.addEventListener("abort", () => resolve("aborted"), { once: true });
      timer = setInterval(() => {
        const left = timeLeft();
        if (left !== null && left <= 0) resolve("deadline");
      }, WATCH_MS);
    });
    let halted: Halt["reason"] | null = null;
    void watch.then((reason) => {
      halted = reason;
    });
    const until = <T>(p: Promise<T>): Promise<T> =>
      Promise.race([
        p,
        watch.then((reason): never => {
          throw new Halt(reason);
        }),
      ]);

    let admissionOpen = !signal.aborted && step.cancellation.requested === null;
    let outstanding: Promise<boolean> | null = null;
    const freezeAdmission = (): void => {
      admissionOpen = false;
    };
    const settleOutstanding = async (): Promise<void> => {
      const pending = outstanding;
      if (pending === null) return;
      await pending.then(() => undefined, () => undefined);
    };
    void exitedPromise.then(freezeAdmission);
    void watch.then(freezeAdmission);
    signal.addEventListener("abort", freezeAdmission, { once: true });
    void step.cancellation.wait().then(freezeAdmission);

    const duplex = acpDuplexFromNodeStreams(child.stdout as never, child.stdin as never);
    const connection = new AcpConnection(duplex, {
      omitJsonRpcHeader: true,
      onDiagnostic: (d) => {
        if (d.kind === AcpDiagnosticKind.UnhandledNotification) {
          inbox.put(JSON.stringify({ method: d.method }));
        } else if (d.kind === AcpDiagnosticKind.FrameError) {
          inbox.put(d.error.line);
        }
      },
    });

    const lines = Object.values(CodexNotification) as string[];
    for (const method of lines) {
      connection.onNotification(method, (params) => {
        const frame = rowOf(params);
        if (threadId && frame.threadId && frame.threadId !== threadId) return;
        if (threadId && method === CodexNotification.ThreadStarted && rowOf(frame.thread).id !== threadId) return;
        if (turnId && frame.turnId && frame.turnId !== turnId) return;
        const completed = method === CodexNotification.TurnCompleted ? rowOf(rowOf(params).turn) : null;
        if (completed !== null && isInFlight(state) && completed.id !== state.turnId) return;
        if (completed !== null) admissionOpen = false;
        inbox.put(JSON.stringify({ method, params }));
        if (method === CodexNotification.TurnStarted) {
          move({ kind: CodexEventKind.TurnStarted, turnId: String(rowOf(rowOf(params).turn).id ?? "") });
        } else if (completed !== null) {
          move({
            kind: CodexEventKind.TurnCompleted,
            turnId: String(completed.id ?? ""),
            status: String(completed.status ?? CodexTurnStatus.Completed) as CodexTurnStatus,
          });
          turnDone();
        }
      });
    }
    const route = this.options.codexRoute as CodexModelRoute | undefined;
    let reportQuota: ((usage: CodexAccountUsage) => void) | undefined;
    let earlyQuota: CodexAccountUsage | undefined;
    for (const method of Object.values(CodexQuietNotification)) {
      connection.onNotification(method, (params) => {
        if (method !== CodexQuietNotification.RateLimitsUpdated || route?.kind !== CodexModelRouteKind.Account || this.quotaObserver === undefined || signal.aborted) return;
        const usage = parseCodexAccountUsage(params);
        if (usage.windows.length === 0) return;
        if (reportQuota === undefined) earlyQuota = usage;
        else reportQuota(usage);
      });
    }
    for (const method of Object.values(CodexApprovalRequest)) {
      connection.onRequest(method, async (params, ctx) => {
        const host = this.host;
        const request = approvalRequestOf(method, params);
        move({ kind: CodexEventKind.ApprovalRequested, requestId: request.toolUseId });
        try {
          const verdict = host === null ? { allow: false, message: "no host" } : await host.approve(request);
          return approvalReplyOf(method, params, verdict, signal.aborted || ctx.signal.aborted);
        } finally {
          move({ kind: CodexEventKind.ApprovalAnswered, requestId: request.toolUseId });
        }
      });
    }

    let threadId = "";
    let turnId = "";
    let timedOut = false;
    let failure: string | null = null;
    move({ kind: CodexEventKind.Spawned });
    try {
      const { approvalPolicy, sandbox } = codexPermissionsFor(this.permissionMode, this.options, this.codex.codingTools, this.readOnly);
      const options = { cwd: this.cwd, approvalPolicy, sandbox, ...(route?.kind === CodexModelRouteKind.Account ? { modelProvider: "openai", ...(this.accountModel === null ? {} : { model: this.accountModel }) } : {}) };
      await until(connection.request(CodexMethod.Initialize, { clientInfo: CODEX_CLIENT, capabilities: { experimentalApi: false } }));
      connection.notify(CodexMethod.Initialized, {});
      move({ kind: CodexEventKind.Initialized });
      if (route?.kind === CodexModelRouteKind.Account) {
        const response = await until(connection.request(CodexMethod.AccountRead, { refreshToken: false }));
        const runtime = { command: this.command, env: { ...env, ...(env.CODEX_HOME === undefined ? {} : { CODEX_HOME: resolve(this.cwd, env.CODEX_HOME) }) } };
        if (!hasChatGptAccount(response)) {
          this.quotaObserver?.(runtime, null);
          throw new Error("Codex needs a ChatGPT account login. Sign in with codex login in the selected Codex home, then refresh Settings > Harnesses.");
        }
        const identity = codexQuotaIdentity(rowOf(response).account);
        if (identity !== null && !signal.aborted) {
          reportQuota = this.quotaObserver?.(runtime, identity);
          if (earlyQuota !== undefined) reportQuota?.(earlyQuota);
        }
        earlyQuota = undefined;
      }
      const resume = typeof this.options.resume === "string" && this.options.resume !== "" ? this.options.resume : null;
      const started = rowOf(
        await until(
          resume !== null
            ? connection.request(CodexMethod.ThreadResume, { threadId: resume, ...options })
            : connection.request(CodexMethod.ThreadStart, options),
        ),
      );
      threadId = String(rowOf(started.thread).id ?? resume ?? "");
      inbox.put(JSON.stringify({ method: CodexNotification.ThreadStarted, params: { thread: { id: threadId } } }));
      if (typeof started.model === "string") {
        inbox.put(JSON.stringify({ method: CodexNotification.ThreadSettingsUpdated, params: {
          threadId, threadSettings: { model: started.model, effort: this.accountEffort ?? started.reasoningEffort },
        } }));
      }
      move({ kind: CodexEventKind.ThreadStarted, threadId });
      const turn = rowOf(
        await until(connection.request(CodexMethod.TurnStart, { threadId, ...(this.accountEffort === null ? {} : { effort: this.accountEffort }), input: codexInput(prompt, promptImages(context)) })),
      );
      turnId = String(rowOf(turn.turn).id ?? "");
      move({ kind: CodexEventKind.TurnStarted, turnId });
      // Serialize corrections. A refused steer and anything behind it stay queued.
      let delivery: Promise<boolean> = Promise.resolve(true);
      const unsubscribe = step.steering?.observe((steer) => {
        delivery = delivery.then(async (ready) => {
          if (!ready || !admissionOpen || !steer.interrupt || !threadId || !turnId || !isInFlight(state)) return false;
          const { text, images } = await nativeSteer(context, steer.message, step, true);
          if (text.length > CODEX_INPUT_CHARACTERS) return false;
          if ((!text && !images.length) || signal.aborted || step.cancellation.requested !== null || !admissionOpen || !isInFlight(state)) return false;
          let acknowledged = false;
          const work = (async (): Promise<boolean> => {
            let attempt: IAiSteerDeliveryAttempt | null = null;
            if (step.steerDelivery !== undefined && step.steerDelivery !== null) {
              attempt = await step.steerDelivery.reserve(steer);
              if (signal.aborted || step.cancellation.requested !== null || !admissionOpen || !isInFlight(state)) {
                if (attempt !== null) await attempt.release();
                return false;
              }
              if (attempt === null) return false;
              const written = await attempt.beginWrite();
              if (signal.aborted || step.cancellation.requested !== null || !admissionOpen || !isInFlight(state)) {
                await attempt.release();
                return false;
              }
              if (!written) {
                await attempt.release();
                return false;
              }
            }
            if (signal.aborted || step.cancellation.requested !== null || !admissionOpen || !isInFlight(state)) {
              if (attempt !== null) await attempt.release();
              return false;
            }
            const left = timeLeft();
            if (left !== null && left <= 0) {
              if (attempt !== null) await attempt.release();
              return false;
            }
            const bound = Math.max(0, Math.min(STEER_SETTLE_MS, left === null ? STEER_SETTLE_MS : left));
            let replyTimer: ReturnType<typeof setTimeout> | undefined;
            const request = connection.request<{ turnId: string }>(CodexMethod.TurnSteer, {
              threadId, expectedTurnId: turnId, input: codexInput(text, images),
            });
            try {
              const outcome = await Promise.race([
                request.then(
                  (result) => ({ kind: "reply" as const, result }),
                  (error: unknown) => ({ kind: "error" as const, error }),
                ),
                exitedPromise.then(() => ({ kind: "exited" as const })),
                watch.then((reason) => ({
                  kind: reason === "deadline" ? ("deadline" as const) : reason === "exited" ? ("exited" as const) : ("cancelled" as const),
                })),
                step.cancellation.wait().then(() => ({ kind: "cancelled" as const })),
                new Promise<{ kind: "deadline" }>((resolve) => {
                  replyTimer = setTimeout(() => resolve({ kind: "deadline" }), bound);
                }),
              ]);
              if (outcome.kind === "reply") {
                if (outcome.result.turnId !== turnId) {
                  if (attempt !== null) await attempt.uncertain(AiSteerDeliveryUncertainty.AmbiguousWrite);
                  return false;
                }
                if (attempt !== null) {
                  const accepted = await attempt.accept(outcome.result.turnId);
                  if (!accepted) {
                    await attempt.uncertain(AiSteerDeliveryUncertainty.TerminalExit);
                    return false;
                  }
                }
                if (!acknowledged) {
                  acknowledged = true;
                  step.steering?.acknowledge(steer);
                }
                return true;
              }
              if (outcome.kind === "error") {
                if (attempt !== null) {
                  if (provesUnusedSteerRejection(outcome.error)) await attempt.release();
                  else if (outcome.error instanceof AcpRpcError) await attempt.uncertain(AiSteerDeliveryUncertainty.AmbiguousWrite);
                  else await attempt.uncertain(AiSteerDeliveryUncertainty.TerminalExit);
                }
                return false;
              }
              if (attempt !== null) {
                const cause = outcome.kind === "deadline"
                  ? AiSteerDeliveryUncertainty.Deadline
                  : outcome.kind === "exited"
                    ? AiSteerDeliveryUncertainty.TerminalExit
                    : AiSteerDeliveryUncertainty.AmbiguousWrite;
                await attempt.uncertain(cause);
              }
              return false;
            } finally {
              if (replyTimer !== undefined) clearTimeout(replyTimer);
            }
          })();
          outstanding = work;
          try {
            return await work;
          } finally {
            if (outstanding === work) outstanding = null;
          }
        }).catch(() => false);
      });
      try {
        await until(Promise.race([turnDonePromise, exitedPromise]));
      } finally {
        unsubscribe?.();
      }
    } catch (error) {
      if (error instanceof Halt) {
        if (error.reason === "deadline") {
          timedOut = true;
          await this.interrupt(connection, state, threadId, turnId, turnDonePromise, move);
        }
      } else {
        failure = error instanceof Error ? error.message : String(error);
      }
    } finally {
      await settleOutstanding();
      if (timer !== null) clearInterval(timer);
      connection.close("the turn ended");
      await stopProcess(child, () => exited);
    }
    if (halted === "aborted" && signal.aborted) {
      return;
    }
    if (spawnError !== null) {
      throw spawnError;
    }
    move({ kind: CodexEventKind.ProcessExited, code: exitCode });
    const finished = state.phase === CodexPhase.Closed || state.phase === CodexPhase.Completed;
    const said = [failure, stderr].filter((part) => part !== null && part !== "").join("\n");
    if (timedOut) {
      inbox.put(aiCliExit(null, stderr, true));
    } else if (finished && failure === null) {
      inbox.put(aiCliExit(0, stderr, false));
    } else {
      inbox.put(aiCliExit(exitCode ?? 1, said, false));
    }
  }

  private async interrupt(
    connection: AcpConnection,
    state: CodexTurnState,
    threadId: string,
    turnId: string,
    turnDone: Promise<void>,
    move: (event: CodexTurnEvent) => void,
  ): Promise<void> {
    if (!isInFlight(state) || turnId === "") {
      return;
    }
    move({ kind: CodexEventKind.InterruptRequested });
    const grace = new Promise<void>((resolve) => setTimeout(resolve, INTERRUPT_GRACE_MS));
    try {
      await Promise.race([connection.request(CodexMethod.TurnInterrupt, { threadId, turnId }), grace]);
      await Promise.race([turnDone, grace]);
    } catch {
    }
  }
}
