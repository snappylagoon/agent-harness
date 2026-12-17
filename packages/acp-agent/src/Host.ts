import {
  ACP_PROTOCOL_VERSION,
  AcpAgentMethod,
  AcpAgentNotification,
  AcpClientMethod,
  AcpClientNotification,
  AcpSessionUpdateKind,
  AcpConnection,
  AcpContentBlockType,
  AcpPermissionOutcome,
  AcpRpcError,
  AcpToolCallStatus,
  acpDepthOf,
  JsonRpcErrorCode,
  invalidParams,
  type AcpContentBlock,
  type AcpDuplex,
  type AcpInitializeResult,
  type AcpLoadSessionResult,
  type AcpSessionModeState,
  type AcpSessionUpdate,
  type AcpNewSessionResult,
  type AcpPromptResult,
  type AcpRequestPermissionOutcome,
  type AcpRequestPermissionResult,
  type AcpToolCallUpdateFields,
} from "@agent-harness/acp";
import { AiAgentEventKind } from "@agent-harness/agent/events/Kinds";
import { AiTurnOutcome } from "@agent-harness/agent/records/Outcome";
import { aiTurnEndOf, type AiTurnEnd } from "@agent-harness/agent/records/TurnEnd";
import { assertNever } from "@agent-harness/core";
import { AiCallErrorKind, type AiCallError } from "@agent-harness/core/Errors";
import { isAgentError } from "@agent-harness/client-sdk";
import type { AgentClient } from "@agent-harness/client-sdk";
import { WireTurnState } from "@agent-harness/protocol";
import {
  ACP_AUTH_METHOD_ID,
  ACP_DEPTH_ENV,
  ACP_MAX_DEPTH,
  AcpExitCode,
  PERMISSION_OPTIONS,
  acpModeState,
  acpToolKindOf,
  AcpModeId,
  isAcpModeId,
} from "./Constants.ts";
import { mcpServersToAttach } from "./McpServers.ts";
import { commandsToAvailable, modeOfSettings, transcriptToUpdates } from "./Replay.ts";
import {
  AcpAgentPhase,
  IDLE_STATE,
  SessionEffectKind,
  SessionEventKind,
  reduceSession,
  type SessionEffect,
  type SessionEvent,
  type SessionState,
} from "./Session.ts";
import { TurnEndResultKind } from "./StopReason.ts";
import { newTranslateContext, translateFeedEvent, type FeedEvent, type TranslateContext } from "./Translate.ts";

/**
 * The runtime host of `agha acp`: one `AcpConnection`, one `reduceSession` state per ACP session, and an `AgentClient`.
 * The host only turns inputs (ACP requests, feed lines, watch items, client answers, the stream closing) into `SessionEvent`s and
 * runs the `SessionEffect`s the reducer returns, feeding each result back as an event. It decides no transition itself.
 *
 * Which agha call serves which ACP message (docs/ACP.md has the table):
 *
 * | ACP | agha |
 * |---|---|
 * | `initialize` | `meta.info` (the version; the options version when it fails) |
 * | `session/new` | `projects.add` (the cwd), `sessions.create` |
 * | `session/load` | `sessions.get`, `sessions.transcript` (every page), `sessions.settings.get`, then the commands (below) |
 * | `session/set_mode` | `sessions.settings.update` (`agent.permissions.mode`) |
 * | commands after `session/new` and `session/load` | `commands.list`, `skills.list` |
 * | `session/prompt` | `turns.start`, `turns.follow` (and `turns.get` when the feed ends without `turn.ended`) |
 * | `session/cancel` | `turns.cancel` |
 * | permission for a turn's own ask (`tool.approval_requested` in the feed) | `turns.answer` |
 * | permission for a sub-agent's stored ask (`approvals.watch`) | `approvals.answer` |
 *
 * A failed `turns.start` (an error, or the message queued behind a turn in flight) goes through the reducer as a synthetic turn
 * that starts and fails at once (`START_FAILED_TURN`), so the prompt is answered by the one reducer.
 */
export type AcpAgentHostOptions = {
  readonly client: AgentClient;
  /** The connection to the editor (the CLI adapts stdin and stdout to it; a test passes one end of `createAcpPipePair`). */
  readonly duplex: AcpDuplex;
  /** The folder the process runs in: the default when a request has no usable cwd. */
  readonly cwd: string;
  /** The environment the depth guard reads. The host sets nothing in it. */
  readonly env: Readonly<Record<string, string | undefined>>;
  /** Aborts like the stream closing. */
  readonly signal?: AbortSignal;
  /** A log line for the person (standard error: standard output carries frames only). */
  readonly note: (text: string) => void;
  /** The version in `agentInfo` when `meta.info` cannot say. */
  readonly version: string;
};

export const AGENT_NAME = "agha";

/** The turn id of a `turns.start` that failed: it exists only inside the host, never on the wire. */
export const START_FAILED_TURN = "start_failed";

const FOLLOW_RETRY_MS = 250;
const TRANSCRIPT_PAGE = 200;

type RequestId = string | number;

/** Where an answer to a permission goes. */
type AskRoute = { readonly kind: "turn" } | { readonly kind: "stored"; readonly raisedSessionId: string | null };
type PendingAsk = { readonly askId: string; readonly toolCall: AcpToolCallUpdateFields; readonly route: AskRoute };
type OpenPrompt = {
  readonly text: string;
  readonly resolve: (result: AcpPromptResult) => void;
  readonly reject: (error: unknown) => void;
};

/** What the host keeps beside the reducer state of one session. */
type Live = {
  readonly id: string;
  state: SessionState;
  tctx: TranslateContext;
  readonly prompts: Map<RequestId, OpenPrompt>;
  /** Stops the follow and the watch of the open turn. */
  turn: AbortController | null;
  readonly routes: Map<string, AskRoute>;
  readonly seen: Set<string>;
  /** A second ask that came while one waits for the client: held until the first is answered. */
  readonly held: PendingAsk[];
  readonly permissions: Map<RequestId, AbortController>;
};

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;
const textOf = (value: unknown): string | null => (typeof value === "string" ? value : null);

/** The text of a prompt: the text blocks, embedded text resources and the links, one per line. The capabilities promise nothing more. */
export function promptText(blocks: readonly AcpContentBlock[]): string {
  const parts: string[] = [];
  for (const block of blocks) {
    switch (block.type) {
      case AcpContentBlockType.Text:
        parts.push(block.text);
        break;
      case AcpContentBlockType.Resource:
        if (typeof block.resource.text === "string") {
          parts.push(`${block.resource.uri}\n${block.resource.text}`);
        }
        break;
      case AcpContentBlockType.ResourceLink:
        parts.push(block.uri);
        break;
      default:
        break;
    }
  }
  return parts.join("\n");
}

/** The turn states that end a turn, and the outcome of each. Any other state (`pending`, `running`, `awaiting_*`) is not an end. */
const END_OUTCOME: Readonly<Record<string, AiTurnOutcome>> = {
  [AiTurnOutcome.Completed]: AiTurnOutcome.Completed,
  [WireTurnState.FinalAnswer]: AiTurnOutcome.Completed,
  [AiTurnOutcome.Canceled]: AiTurnOutcome.Canceled,
  [AiTurnOutcome.Exhausted]: AiTurnOutcome.Exhausted,
  [AiTurnOutcome.Failed]: AiTurnOutcome.Failed,
  [WireTurnState.TimedOut]: AiTurnOutcome.Failed,
};

const failedError = (message: string): AiCallError => ({ kind: AiCallErrorKind.Request, code: "turn_failed", message, retryable: false, partial: null });

/** The `AiTurnEnd` of a `turn.ended` event or a turn state; null when the state is not an end. `turn.ended` carries an outcome (`completed`), the turn record a state (`final_answer`). */
export function turnEndOf(state: unknown, detail: Record<string, unknown> = {}): AiTurnEnd | null {
  const outcome = typeof state === "string" && Object.hasOwn(END_OUTCOME, state) ? END_OUTCOME[state]! : null;
  if (outcome === null) {
    return null;
  }
  const reason = textOf(detail.reason);
  const error = isRecord(detail.error) && typeof detail.error.message === "string" && typeof detail.error.kind === "string" ? (detail.error as unknown as AiCallError) : failedError(reason ?? `the turn ended ${String(state)}`);
  const exhaustedBy = textOf(detail.exhaustedBy);
  return aiTurnEndOf(outcome, {
    error,
    reason,
    ...(exhaustedBy === null ? {} : { exhaustedBy: exhaustedBy as never }),
  });
}

const failedEnd = (message: string): AiTurnEnd => aiTurnEndOf(AiTurnOutcome.Failed, { error: failedError(message), reason: message });

function rpcErrorOf(error: unknown): AcpRpcError {
  if (error instanceof AcpRpcError) {
    return error;
  }
  if (isAgentError(error)) {
    return new AcpRpcError(JsonRpcErrorCode.InternalError, error.message, { code: error.code });
  }
  return new AcpRpcError(JsonRpcErrorCode.InternalError, error instanceof Error ? error.message : String(error));
}

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** Runs the agent until the stream closes or the signal aborts. Resolves with the exit code; never rejects. */
export async function runAcpAgent(options: AcpAgentHostOptions): Promise<number> {
  const { client, duplex, note } = options;
  const depth = acpDepthOf(options.env);
  if (depth > ACP_MAX_DEPTH) {
    note(`agha acp refused to start: ${ACP_DEPTH_ENV}=${depth} is above ${ACP_MAX_DEPTH} (agha started itself in a loop)`);
    duplex.close();
    return AcpExitCode.DepthRefused;
  }

  const sessions = new Map<string, Live>();
  const work = new Set<Promise<unknown>>();
  /** The sessions that have editor MCP servers attached (so they are detached on a second load and at shutdown). */
  const attached = new Set<string>();
  let nextPermissionId = 1;
  let finished = false;
  let finish: (code: number) => void = () => undefined;
  const exited = new Promise<number>((resolve) => {
    finish = resolve;
  });

  const connection: AcpConnection = new AcpConnection(duplex, {
    onClosed: () => void shutdown(),
    onDiagnostic: (diagnostic) => note(`acp: ${diagnostic.kind}`),
  });

  /** Runs async work that must not crash the host: a failure is a log line. Shutdown waits for it. */
  const track = (promise: Promise<unknown>, what: string): void => {
    const guarded = promise.catch((error: unknown) => note(`${what} failed: ${messageOf(error)}`));
    work.add(guarded);
    void guarded.finally(() => work.delete(guarded));
  };

  async function shutdown(): Promise<void> {
    if (finished) {
      return;
    }
    finished = true;
    for (const live of sessions.values()) {
      dispatch(live, { kind: SessionEventKind.StdinClosed });
      // the cancel calls are out; the follows and the open permission requests would wait for ever
      live.turn?.abort();
      for (const abort of live.permissions.values()) {
        abort.abort();
      }
    }
    await Promise.allSettled([...work]);
    // the editor's own MCP servers go with its sessions
    await Promise.allSettled([...attached].map((id) => detachServers(id)));
    connection.close("agha acp is shutting down");
    finish(AcpExitCode.Ok);
  }

  // ---- the editor's MCP servers ----

  /** Detaches what the session has (a failure is a note: the host goes on). */
  async function detachServers(id: string): Promise<void> {
    attached.delete(id);
    try {
      await client.mcp.sessionServers.detach({ sessionId: id });
    } catch (error) {
      note(`mcp: detaching the servers of session ${id} failed: ${messageOf(error)}`);
    }
  }

  /** Mounts the servers of `session/new` and `session/load` for one session (a load replaces what the session had). Never throws: a failure is a note, not a failed session. */
  async function attachServers(id: string, mcpServers: unknown): Promise<void> {
    if (attached.has(id)) {
      await detachServers(id);
    }
    const { servers, skipped } = mcpServersToAttach(mcpServers);
    for (const line of skipped) {
      note(`mcp: server skipped, ${line}`);
    }
    if (servers.length === 0) {
      return;
    }
    attached.add(id);
    try {
      const page = await client.mcp.sessionServers.attach({ sessionId: id, servers: servers.map((server) => ({ ...server, ...(server.args === undefined ? {} : { args: [...server.args] }) })) });
      // the view has the target, never the env or header values
      for (const view of page.items) {
        note(`mcp: ${view.id} (${view.transport}) ${view.status}${view.error === null ? "" : `: ${view.error}`}`);
      }
    } catch (error) {
      note(`mcp: attaching the servers of session ${id} failed: ${messageOf(error)}`);
    }
  }

  // ---- the one place that applies the reducer ----

  function dispatch(live: Live, event: SessionEvent): void {
    const reduction = reduceSession(live.state, event);
    live.state = reduction.state;
    for (const effect of reduction.effects) {
      run(live, effect);
    }
    drainHeld(live);
  }

  function drainHeld(live: Live): void {
    const { state } = live;
    if (state.phase === AcpAgentPhase.Prompting && state.turnId !== null && live.held.length > 0) {
      dispatchAsk(live, state.turnId, live.held.shift()!);
    } else if (state.phase !== AcpAgentPhase.Prompting && state.phase !== AcpAgentPhase.WaitingPermission) {
      live.held.length = 0;
    }
  }

  function dispatchAsk(live: Live, turnId: string, ask: PendingAsk): void {
    live.routes.set(ask.askId, ask.route);
    dispatch(live, { kind: SessionEventKind.ApprovalRequested, turnId, askId: ask.askId, permissionRequestId: nextPermissionId++, toolCall: ask.toolCall });
  }

  /** A permission the turn needs: sent now, or held while another one waits for the client. Duplicates and late asks are dropped. */
  function offerAsk(live: Live, ask: PendingAsk): void {
    if (live.seen.has(ask.askId)) {
      return;
    }
    live.seen.add(ask.askId);
    const { state } = live;
    if (state.phase === AcpAgentPhase.Prompting && state.turnId !== null) {
      dispatchAsk(live, state.turnId, ask);
    } else if (state.phase === AcpAgentPhase.WaitingPermission) {
      live.held.push(ask);
    }
  }

  function run(live: Live, effect: SessionEffect): void {
    switch (effect.kind) {
      case SessionEffectKind.StartTurn:
        startTurn(live, effect.promptRequestId);
        return;
      case SessionEffectKind.SendUpdate:
        connection.notify(AcpClientNotification.SessionUpdate, { sessionId: live.id, update: effect.update });
        return;
      case SessionEffectKind.RequestPermission:
        askClient(live, effect.permissionRequestId, effect.askId, effect.toolCall);
        return;
      case SessionEffectKind.CancelPermissionRequest:
        live.permissions.get(effect.permissionRequestId)?.abort();
        return;
      case SessionEffectKind.AnswerApproval:
        answerApproval(live, effect.askId, effect.approved, effect.duration);
        return;
      case SessionEffectKind.CancelTurn:
        if (effect.turnId !== START_FAILED_TURN) {
          track(client.turns.cancel({ sessionId: live.id, turnId: effect.turnId }), "turns.cancel");
        }
        return;
      case SessionEffectKind.AnswerPrompt: {
        const prompt = takePrompt(live, effect.requestId);
        live.turn?.abort();
        if (effect.answer.kind === TurnEndResultKind.Stop) {
          prompt?.resolve({ stopReason: effect.answer.stopReason });
        } else {
          prompt?.reject(new AcpRpcError(JsonRpcErrorCode.InternalError, effect.answer.message));
        }
        return;
      }
      case SessionEffectKind.RefusePrompt:
        takePrompt(live, effect.requestId)?.reject(new AcpRpcError(JsonRpcErrorCode.InvalidRequest, effect.message));
        return;
      default:
        assertNever(effect);
    }
  }

  function takePrompt(live: Live, requestId: RequestId): OpenPrompt | undefined {
    const prompt = live.prompts.get(requestId);
    live.prompts.delete(requestId);
    return prompt;
  }

  // ---- effects that call agha ----

  function startTurn(live: Live, requestId: RequestId): void {
    const message = live.prompts.get(requestId)?.text ?? "";
    const turn = new AbortController();
    live.turn = turn;
    live.routes.clear();
    live.seen.clear();
    live.held.length = 0;
    track(
      (async () => {
        let turnId: string | null = null;
        let failure: string | null = null;
        try {
          const started = await client.turns.start({ sessionId: live.id, message });
          turnId = started.turn?.id ?? null;
          if (turnId === null) {
            failure = "the session has a turn in flight: the message was queued, not run";
          }
        } catch (error) {
          failure = messageOf(error);
        }
        if (turnId === null) {
          dispatch(live, { kind: SessionEventKind.TurnStarted, turnId: START_FAILED_TURN });
          dispatch(live, { kind: SessionEventKind.TurnEnded, turnId: START_FAILED_TURN, end: failedEnd(failure ?? "turns.start failed") });
          return;
        }
        dispatch(live, { kind: SessionEventKind.TurnStarted, turnId });
        track(watchApprovals(live, turn.signal), "approvals.watch");
        await followTurn(live, turnId, turn.signal);
      })(),
      "turn",
    );
  }

  /** Feed lines to events, until the turn ends. A feed that ends without `turn.ended` is settled from the turn record. */
  async function followTurn(live: Live, turnId: string, signal: AbortSignal): Promise<void> {
    let after: string | null = null;
    while (!signal.aborted) {
      try {
        const stream = client.turns.follow({ sessionId: live.id, turnId, ...(after === null ? {} : { after }) }, { signal });
        for await (const line of stream) {
          after = stream.cursor ?? after;
          const event = isRecord(line) && isRecord(line.e) ? (line.e as FeedEvent) : null;
          if (event === null) {
            continue;
          }
          if (event.kind === AiAgentEventKind.TurnEnded) {
            const end = turnEndOf(event.state, event);
            if (end !== null) {
              dispatch(live, { kind: SessionEventKind.TurnEnded, turnId, end });
              return;
            }
            continue;
          }
          feedEvent(live, turnId, event);
        }
        if (signal.aborted) {
          return;
        }
        const state = (await client.turns.get({ sessionId: live.id, turnId })).turn.state;
        const end = turnEndOf(state);
        if (end !== null) {
          dispatch(live, { kind: SessionEventKind.TurnEnded, turnId, end });
          return;
        }
      } catch (error) {
        if (signal.aborted) {
          return;
        }
        dispatch(live, { kind: SessionEventKind.TurnEnded, turnId, end: failedEnd(messageOf(error)) });
        return;
      }
      // the turn waits (a question, a tool): follow again from the last cursor
      await new Promise<void>((resolve) => setTimeout(resolve, FOLLOW_RETRY_MS));
    }
  }

  function feedEvent(live: Live, turnId: string, event: FeedEvent): void {
    const translation = translateFeedEvent(event, live.tctx);
    live.tctx = translation.ctx;
    dispatch(live, { kind: SessionEventKind.FeedEvent, turnId, updates: translation.updates });
    if (event.kind === AiAgentEventKind.ToolApprovalRequested && isRecord(event.call)) {
      const toolUseId = textOf(event.call.toolUseId);
      const name = textOf(event.call.name) ?? "tool";
      const askId = textOf(event.askId) ?? (toolUseId === null ? null : `approve:${toolUseId}`);
      if (askId !== null) {
        const toolCall: AcpToolCallUpdateFields = { toolCallId: toolUseId ?? askId, title: name, kind: acpToolKindOf(name), status: AcpToolCallStatus.Pending, rawInput: event.call.input };
        offerAsk(live, { askId, toolCall, route: { kind: "turn" } });
      }
    }
  }

  /** The stored asks of sub-agents (`approvals.watch`): the turn's own asks come from the feed, so the `turn` form is skipped. */
  async function watchApprovals(live: Live, signal: AbortSignal): Promise<void> {
    try {
      for await (const raw of client.approvals.watch({ sessionId: live.id }, { signal })) {
        const item: unknown = raw;
        if (!isRecord(item) || item.change !== "raised" || !isRecord(item.approval)) {
          continue;
        }
        const approval = item.approval;
        const askId = textOf(approval.askId);
        if (askId === null) {
          continue;
        }
        const tool = textOf(approval.tool) ?? "tool";
        const toolCall: AcpToolCallUpdateFields = { toolCallId: askId, title: textOf(approval.title) ?? tool, kind: acpToolKindOf(tool), status: AcpToolCallStatus.Pending, rawInput: approval.input };
        offerAsk(live, { askId, toolCall, route: { kind: "stored", raisedSessionId: textOf(approval.raisedSessionId) } });
      }
    } catch (error) {
      if (!signal.aborted) {
        note(`approvals.watch ended: ${messageOf(error)} (sub-agent asks are not shown)`);
      }
    }
  }

  function askClient(live: Live, permissionRequestId: RequestId, askId: string, toolCall: AcpToolCallUpdateFields): void {
    const abort = new AbortController();
    live.permissions.set(permissionRequestId, abort);
    const cancelled: AcpRequestPermissionOutcome = { outcome: AcpPermissionOutcome.Cancelled };
    track(
      connection
        .request<AcpRequestPermissionResult>(AcpClientMethod.SessionRequestPermission, { sessionId: live.id, toolCall, options: PERMISSION_OPTIONS }, { signal: abort.signal })
        .then((result) => (isRecord(result) && isRecord(result.outcome) ? result.outcome : cancelled), () => cancelled)
        .then((outcome) => {
          live.permissions.delete(permissionRequestId);
          dispatch(live, { kind: SessionEventKind.ClientAnswered, askId, outcome });
        }),
      "session/request_permission",
    );
  }

  function answerApproval(live: Live, askId: string, approved: boolean, duration: "once" | "turn" | "session"): void {
    const route = live.routes.get(askId) ?? { kind: "turn" as const };
    const state = live.state;
    if (route.kind === "stored") {
      track(
        client.approvals.answer({ sessionId: live.id, askId, ...(route.raisedSessionId === null ? {} : { raisedSessionId: route.raisedSessionId }), approved, duration }),
        "approvals.answer",
      );
    } else if ("turnId" in state && state.turnId !== null) {
      track(client.turns.answer({ sessionId: live.id, turnId: state.turnId, askId, approved, duration }), "turns.answer");
    }
  }

  // ---- ACP requests ----

  const newLive = (id: string): Live => ({ id, state: IDLE_STATE, tctx: newTranslateContext(id), prompts: new Map(), turn: null, routes: new Map(), seen: new Set(), held: [], permissions: new Map() });

  /** The modes of a session: the current one is read from its settings; a failed read is a note and the default. */
  async function modesOf(sessionId: string): Promise<AcpSessionModeState> {
    const view = await client.sessions.settings.get({ sessionId }).catch((error: unknown) => {
      note(`sessions.settings.get failed: ${messageOf(error)} (mode shown as manual)`);
      return null;
    });
    return acpModeState(view === null ? AcpModeId.Manual : modeOfSettings(view));
  }

  /** Runs `send` on the next macrotask: the response of the request being answered is written before it. Shutdown waits for it. */
  function afterResponse(send: () => Promise<void> | void, what: string): void {
    track(new Promise<void>((resolve) => setTimeout(resolve, 0)).then(send), what);
  }

  function sendUpdateAfterResponse(sessionId: string, update: AcpSessionUpdate): void {
    afterResponse(() => {
      if (!finished) {
        connection.notify(AcpClientNotification.SessionUpdate, { sessionId, update });
      }
    }, "session/update");
  }

  /** The one `available_commands_update`: a list that fails is a note and an empty part, never a failed request. */
  function sendCommandsAfterResponse(sessionId: string): void {
    afterResponse(async () => {
      const items = async (what: string, call: () => Promise<{ readonly items: readonly unknown[] }>): Promise<readonly unknown[]> => {
        try {
          return (await call()).items;
        } catch (error) {
          note(`${what} failed: ${messageOf(error)} (not in the command list)`);
          return [];
        }
      };
      const [commands, skills] = await Promise.all([items("commands.list", () => client.commands.list({ sessionId })), items("skills.list", () => client.skills.list({ sessionId }))]);
      if (!finished) {
        connection.notify(AcpClientNotification.SessionUpdate, {
          sessionId,
          update: { sessionUpdate: AcpSessionUpdateKind.AvailableCommandsUpdate, availableCommands: commandsToAvailable(commands, skills) },
        });
      }
    }, "available_commands_update");
  }

  const sessionOf = (params: unknown): Live => {
    const id = isRecord(params) ? textOf(params.sessionId) : null;
    const live = id === null ? undefined : sessions.get(id);
    if (live === undefined) {
      throw invalidParams(`unknown session ${id ?? "(no sessionId)"}`);
    }
    return live;
  };

  connection.onRequest(AcpAgentMethod.Initialize, async (params): Promise<AcpInitializeResult> => {
    if (!isRecord(params) || typeof params.protocolVersion !== "number") {
      throw invalidParams("initialize needs a numeric protocolVersion");
    }
    const info = await client.meta.info().catch(() => null);
    return {
      protocolVersion: ACP_PROTOCOL_VERSION,
      agentInfo: { name: AGENT_NAME, title: "agha", version: info?.serverVersion ?? options.version },
      // only what is true: loadSession (the stored transcript is replayed), text prompts only, client MCP servers over stdio and http (not sse), no use of the client's files or terminals
      agentCapabilities: {
        loadSession: true,
        promptCapabilities: { image: false, audio: false, embeddedContext: false },
        mcpCapabilities: { http: true, sse: false },
      },
      authMethods: [
        { id: ACP_AUTH_METHOD_ID, name: "agha connection", description: "The connection agha acp was started with (--local, or --url with the profile's token).", type: "agent" },
      ],
    };
  });

  connection.onRequest(AcpAgentMethod.Authenticate, (params) => {
    const methodId = isRecord(params) ? textOf(params.methodId) : null;
    if (methodId !== ACP_AUTH_METHOD_ID) {
      throw invalidParams(`unknown auth method ${methodId ?? "(none)"}`);
    }
    return {};
  });

  connection.onRequest(AcpAgentMethod.SessionNew, async (params): Promise<AcpNewSessionResult> => {
    const cwd = isRecord(params) ? textOf(params.cwd) : null;
    if (cwd === null || cwd === "") {
      throw invalidParams("session/new needs a cwd");
    }
    try {
      const project = await client.projects.add({ path: cwd }).catch((error: unknown) => {
        note(`session/new: no project for ${cwd}: ${messageOf(error)}`);
        return null;
      });
      const created = await client.sessions.create({ sessionType: "chat", ...(project === null ? {} : { project: project.id }) });
      const id = created.session.id;
      sessions.set(id, newLive(id));
      await attachServers(id, isRecord(params) ? params.mcpServers : undefined);
      const modes = await modesOf(id);
      sendCommandsAfterResponse(id);
      return { sessionId: id, modes };
    } catch (error) {
      throw rpcErrorOf(error);
    }
  });

  connection.onRequest(AcpAgentMethod.SessionLoad, async (params): Promise<AcpLoadSessionResult> => {
    const id = isRecord(params) ? textOf(params.sessionId) : null;
    const cwd = isRecord(params) ? textOf(params.cwd) : null;
    if (id === null || id === "") {
      throw invalidParams("session/load needs a sessionId");
    }
    if (cwd === null || cwd === "") {
      throw invalidParams("session/load needs a cwd");
    }
    const existing = sessions.get(id);
    // the replay would interleave with the live updates of the open turn: refused (the editor loads again when the prompt ends)
    if (existing !== undefined && existing.state.phase !== AcpAgentPhase.Idle) {
      throw new AcpRpcError(JsonRpcErrorCode.InvalidRequest, `session ${id} has a prompt open: load it when the prompt ends`);
    }
    try {
      await client.sessions.get({ sessionId: id }).catch((error: unknown) => {
        if (isAgentError(error) && error.code === "session_not_found") {
          throw invalidParams(`unknown session ${id}`);
        }
        throw error;
      });
      const turns: unknown[] = [];
      let cursor: string | undefined;
      do {
        const page = await client.sessions.transcript({ sessionId: id, limit: TRANSCRIPT_PAGE, ...(cursor === undefined ? {} : { cursor }) });
        turns.push(...page.items);
        cursor = page.nextCursor ?? undefined;
      } while (cursor !== undefined);
      const modes = await modesOf(id);
      // the fetches took time: a prompt may have opened meanwhile (the same refusal)
      if (sessions.get(id) !== undefined && sessions.get(id)!.state.phase !== AcpAgentPhase.Idle) {
        throw new AcpRpcError(JsonRpcErrorCode.InvalidRequest, `session ${id} has a prompt open: load it when the prompt ends`);
      }
      for (const update of transcriptToUpdates(turns, id)) {
        connection.notify(AcpClientNotification.SessionUpdate, { sessionId: id, update });
      }
      if (!sessions.has(id)) {
        sessions.set(id, newLive(id));
      }
      await attachServers(id, isRecord(params) ? params.mcpServers : undefined);
      sendCommandsAfterResponse(id);
      return { modes };
    } catch (error) {
      throw rpcErrorOf(error);
    }
  });

  connection.onRequest(AcpAgentMethod.SessionSetMode, async (params) => {
    const live = sessionOf(params);
    const modeId = isRecord(params) ? textOf(params.modeId) : null;
    if (!isAcpModeId(modeId)) {
      throw invalidParams(`unknown mode ${modeId ?? "(no modeId)"}`);
    }
    try {
      // the permission mode of the session's own settings layer: the next turn runs with it (the open turn keeps the one it started with)
      await client.sessions.settings.update({ sessionId: live.id, config: { agent: { permissions: { mode: modeId } } } });
    } catch (error) {
      throw rpcErrorOf(error);
    }
    sendUpdateAfterResponse(live.id, { sessionUpdate: AcpSessionUpdateKind.CurrentModeUpdate, currentModeId: modeId });
    return {};
  });

  connection.onRequest(AcpAgentMethod.SessionPrompt, (params, ctx): Promise<AcpPromptResult> => {
    const live = sessionOf(params);
    const blocks = isRecord(params) && Array.isArray(params.prompt) ? (params.prompt as AcpContentBlock[]) : null;
    if (blocks === null) {
      throw invalidParams("session/prompt needs a prompt (a list of content blocks)");
    }
    return new Promise<AcpPromptResult>((resolve, reject) => {
      // a refused (second) prompt must not replace the text of the open one
      if (live.state.phase === AcpAgentPhase.Idle) {
        live.prompts.set(ctx.id, { text: promptText(blocks), resolve, reject });
        // `$/cancel_request` on the prompt behaves like `session/cancel`; the connection has answered the request already
        ctx.signal.addEventListener("abort", () => dispatch(live, { kind: SessionEventKind.CancelReceived }), { once: true });
      } else {
        live.prompts.set(ctx.id, { text: "", resolve, reject });
      }
      dispatch(live, { kind: SessionEventKind.PromptReceived, requestId: ctx.id });
    });
  });

  connection.onNotification(AcpAgentNotification.SessionCancel, (params) => {
    const id = isRecord(params) ? textOf(params.sessionId) : null;
    const live = id === null ? undefined : sessions.get(id);
    if (live !== undefined) {
      dispatch(live, { kind: SessionEventKind.CancelReceived });
    }
  });

  // ---- lifetime ----

  if (options.signal?.aborted === true) {
    void shutdown();
  } else {
    options.signal?.addEventListener("abort", () => void shutdown(), { once: true });
  }
  return exited;
}
