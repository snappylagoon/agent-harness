
import { isDeepStrictEqual } from "node:util";

import {
  HOOK_DEFAULT_TENANT,
  HookDecisionKind,
  HookEvent,
  HookKind,
  NOTIFICATION_TITLES,
  NotificationKind,
  ORIGIN_SESSION_METADATA,
  TurnHooks,
} from "@agent-harness/agent";
import { AiErrorCode, AiMessageSchema, TextSourceKind, aiMessageModelText } from "@agent-harness/core";
import type { AiMessage } from "@agent-harness/core";
import { SessionRefused } from "./Errors";
import type { HookDispatcher, HookFields, HookRunScope } from "@agent-harness/agent";
import { SessionEventKind } from "./Events";
import type { TraceEvent } from "./Events";
import type { SessionFile } from "./records/File";
import type { Session } from "./records/Session";
import { SessionTurnState, type SessionTurn } from "./records/Turn";
import { SUBAGENT_SESSION_TYPE } from "./services/SessionSubAgents";
import type { SessionEnv } from "./services/Support";

type Created = Extract<TraceEvent, { readonly kind: typeof SessionEventKind.SessionCreated }>;

export function sessionStartFields(event: Created): HookFields {
  return {
    source: "create",
    agent_id: event.agentId,
    session_type: event.sessionType,
    owner_id: event.ownerId,
    trigger: event.trigger,
    session_source: event.source,
    labels: { ...event.labels },
    parent_session_id: event.parentSessionId,
    parent_turn_id: event.parentTurnId,
  };
}

export class SessionHookEvents {
  private readonly before: { event: string; fields: HookFields }[] = [];

  readonly sink = (event: TraceEvent): void => {
    if (event.kind === SessionEventKind.SessionCreated) {
      this.before.push({ event: HookEvent.SessionStart, fields: sessionStartFields(event) });
    }
  };

  scope(session: Session): HookRunScope {
    const delegate =
      session.sessionType === SUBAGENT_SESSION_TYPE && session.parentSessionId !== null
        ? { name: session.agentRef, parentSessionId: session.parentSessionId, parentTurnId: session.parentTurnId }
        : null;
    return { sessionId: session.id, tenant: session.tenant, delegate, events: [...this.before], deferTurnEndNotification: true };
  }
}

const FAILED_TURN_STATES: readonly SessionTurnState[] = [
  SessionTurnState.Failed,
  SessionTurnState.Exhausted,
  SessionTurnState.Canceled,
  SessionTurnState.TimedOut,
];

function originSessionOf(turn: SessionTurn): string | null {
  const metadata = turn.request["metadata"];
  if (typeof metadata !== "object" || metadata === null || Array.isArray(metadata)) {
    return null;
  }
  const value = (metadata as Record<string, unknown>)[ORIGIN_SESSION_METADATA];
  return typeof value === "string" && value.length > 0 ? value : null;
}

export function emitTurnNotification(env: SessionEnv, turn: SessionTurn): void {
  if (env.hooks === null) {
    return;
  }
  const kind =
    turn.state === SessionTurnState.FinalAnswer
      ? NotificationKind.TurnFinished
      : FAILED_TURN_STATES.includes(turn.state)
        ? NotificationKind.TurnFailed
        : null;
  if (kind === null) {
    return;
  }
  const hooks = new TurnHooks({
    dispatcher: env.hooks,
    context: { sessionId: turn.sessionId, tenant: turn.tenant, turnId: turn.id },
    now: () => env.clock.now(),
  });
  hooks.emit(HookEvent.Notification, {
    kind,
    title: NOTIFICATION_TITLES[kind],
    ref: null,
    tool_use_id: null,
    tool_name: null,
    state: turn.state,
    origin_session_id: originSessionOf(turn),
  });
}

export function emitSessionEnd(
  env: SessionEnv,
  session: Session,
  ended: { readonly reason: "closed" | "deleted"; readonly fromState: string; readonly toState: string | null },
): void {
  if (env.hooks === null) {
    return;
  }
  const hooks = new TurnHooks({
    dispatcher: env.hooks,
    context: { sessionId: session.id, tenant: session.tenant, turnId: null },
    now: () => env.clock.now(),
  });
  const fire = () => hooks.emit(HookEvent.SessionEnd, {
    reason: ended.reason,
    session_type: session.sessionType,
    owner_id: session.ownerId,
    from_state: ended.fromState,
    to_state: ended.toState,
  });
  if (env.uow.afterCommit === undefined) fire();
  else env.uow.afterCommit(fire);
}

export type FileChange = "attached" | "deleted" | "ingested" | "ingest_failed" | "ingest_unsupported";

export const FILE_HASH_PREFIX = 12;

export function emitFileChanged(env: SessionEnv, file: SessionFile, change: FileChange): void {
  if (env.hooks === null) {
    return;
  }
  const hooks = new TurnHooks({
    dispatcher: env.hooks,
    context: { sessionId: file.sessionId, tenant: file.tenant, turnId: null },
    now: () => env.clock.now(),
  });
  hooks.emit(HookEvent.FileChanged, {
    change,
    file_id: file.id,
    name: file.name,
    media_type: file.mediaType,
    bytes: file.bytes,
    sha256_prefix: file.sha256.slice(0, FILE_HASH_PREFIX),
    unit_count: change === "ingested" ? file.unitCount : null,
  });
}

export type WorktreeChange = {
  readonly projectId: string;
  readonly repo: string;
  readonly branch: string | null;
  readonly path: string;
};

export function emitWorktreeChange(
  input: { readonly dispatcher: HookDispatcher | null; readonly tenant: string; readonly now: () => Date },
  kind: "create" | "remove",
  change: WorktreeChange,
): void {
  if (input.dispatcher === null) {
    return;
  }
  const hooks = new TurnHooks({ dispatcher: input.dispatcher, context: { sessionId: null, tenant: input.tenant, turnId: null }, now: input.now });
  hooks.emit(kind === "create" ? HookEvent.WorktreeCreate : HookEvent.WorktreeRemove, {
    path: change.path,
    project_id: change.projectId,
    repo: change.repo,
    branch: change.branch,
  });
}

export function emitSubagentStart(
  env: SessionEnv,
  started: {
    readonly child: Session;
    readonly childTurnId: string;
    readonly parentSessionId: string;
    readonly parentTurnId: string;
    readonly parentCallId: string;
    readonly delegate: string;
    readonly task: string;
    readonly budget: { readonly maxSteps?: number; readonly maxSeconds?: number; readonly wrapUpSeconds?: number };
  },
): void {
  if (env.hooks === null) {
    return;
  }
  const hooks = new TurnHooks({
    dispatcher: env.hooks,
    context: { sessionId: started.child.id, tenant: started.child.tenant, turnId: started.childTurnId },
    now: () => env.clock.now(),
  });
  hooks.emit(HookEvent.SubagentStart, {
    agent_name: started.delegate,
    child_session_id: started.child.id,
    child_turn_id: started.childTurnId,
    parent_session_id: started.parentSessionId,
    parent_turn_id: started.parentTurnId,
    parent_call_id: started.parentCallId,
    task_chars: started.task.length,
    max_steps: started.budget.maxSteps,
    max_seconds: started.budget.maxSeconds,
  });
}

export function emitAssignmentDelivery(
  env: SessionEnv,
  parent: Session,
  event: typeof HookEvent.SubagentQuestion | typeof HookEvent.SubagentEnd,
  fields: HookFields,
): void {
  if (env.hooks === null) return;
  const hooks = new TurnHooks({
    dispatcher: env.hooks,
    context: { sessionId: parent.id, tenant: parent.tenant, turnId: null },
    now: () => env.clock.now(),
  });
  hooks.emit(event, { ...fields, parent_session_id: parent.id });
}

export async function gateUserPrompt(env: SessionEnv, session: Session, message: AiMessage): Promise<AiMessage> {
  if (env.hooks === null) {
    return message;
  }
  const hooks = new TurnHooks({
    dispatcher: env.hooks,
    context: { sessionId: session.id, tenant: session.tenant, turnId: null },
    now: () => env.clock.now(),
  });
  if (!hooks.active) {
    return message;
  }
  const seen = (text: string): string => {
    const screened = env.screen !== null ? env.screen(text) : text;
    return env.redactor !== null ? env.redactor.scrub(screened) : screened;
  };
  const verdict = await hooks.gate(HookEvent.UserPromptSubmit, {
    prompt: seen(aiMessageModelText(message)),
    author_id: message.caller !== null ? message.caller.id : null,
    session_type: session.sessionType,
    attachments: message.content.flatMap((file) => (file.kind === "file" ? [file] : [])).map((file) => ({ name: file.name, media_type: file.mediaType })),
  });
  const by = verdict.blockedBy ?? "a hook";
  if (verdict.decision === HookDecisionKind.Block) {
    throw new SessionRefused(AiErrorCode.HookBlocked, verdict.reason ?? `hook ${by} blocked the message`, { hook: verdict.blockedBy });
  }
  if (verdict.decision === HookDecisionKind.Ask) {
    const why = verdict.reason !== null ? `: ${verdict.reason}` : "";
    throw new SessionRefused(AiErrorCode.HookBlocked, `a hook asks for approval of this message, and a send has no one to ask${why}`, {
      hook: verdict.blockedBy,
      ask: true,
    });
  }
  const modified = verdict.modifiedInput;
  if (modified !== undefined && typeof modified !== "string") {
    throw new SessionRefused(AiErrorCode.HookBlocked, "a hook changed the prompt to something that is not text");
  }
  if (modified === undefined && verdict.additionalContext === null) {
    return message;
  }
  let content: AiMessage["content"] = message.content;
  if (modified !== undefined) {
    const reads = (part: AiMessage["content"][number]): boolean => part.kind === "text" && (part.source === undefined || part.source.kind === TextSourceKind.Command);
    const at = content.findIndex(reads);
    const kept = content.map((part, index) => (index === at ? { kind: "text" as const, text: modified, ...(part.kind === "text" && part.source !== undefined ? { source: part.source } : {}) } : part)).filter((part, index) => part.kind !== "text" || index === at || part.source !== undefined);
    content = at < 0 ? [{ kind: "text", text: modified }, ...kept] : kept;
  }
  if (verdict.additionalContext !== null) {
    const gates = env.hooks.hooks(HookEvent.UserPromptSubmit).filter((spec) => spec.kind === HookKind.Gate).map((spec) => spec.id);
    content = [...content, { kind: "text", text: `[context from hook ${gates.join(", ")}]\n${verdict.additionalContext}` }];
  }
  return AiMessageSchema.parse({ ...message, content });
}

export const ConfigLayer = {
  Session: "session",
  SessionType: "session_type",
  Deployment: "deployment",
  PluginRegistry: "plugin_registry",
} as const;

function leafPaths(value: unknown, prefix: string, into: Map<string, unknown>): void {
  if (typeof value === "object" && value !== null && !Array.isArray(value) && !(value instanceof Date)) {
    for (const [key, inner] of Object.entries(value)) {
      leafPaths(inner, prefix === "" ? key : `${prefix}.${key}`, into);
    }
    return;
  }
  into.set(prefix, value);
}

export function changedKeys(before: unknown, after: unknown): string[] {
  const left = new Map<string, unknown>();
  const right = new Map<string, unknown>();
  leafPaths(before ?? {}, "", left);
  leafPaths(after ?? {}, "", right);
  const keys = new Set([...left.keys(), ...right.keys()]);
  keys.delete("");
  return [...keys].filter((key) => !isDeepStrictEqual(left.get(key), right.get(key))).sort();
}

export function emitConfigChange(
  env: Pick<SessionEnv, "hooks" | "clock">,
  change: {
    readonly layer: string;
    readonly targetId: string;
    readonly keys: readonly string[];
    readonly sessionId?: string | null;
    readonly tenant?: string;
    readonly sessionType?: string | null;
    readonly restoredFrom?: number | null;
  },
): void {
  if (env.hooks === null || change.keys.length === 0) {
    return;
  }
  const hooks = new TurnHooks({
    dispatcher: env.hooks,
    context: { sessionId: change.sessionId ?? null, tenant: change.tenant ?? HOOK_DEFAULT_TENANT, turnId: null },
    now: () => env.clock.now(),
  });
  hooks.emit(HookEvent.ConfigChange, {
    layer: change.layer,
    target_id: change.targetId,
    keys: [...change.keys],
    session_type: change.sessionType ?? null,
    restored_from: change.restoredFrom ?? null,
  });
}

export { emitAssignmentDelivery as emitDelegateDelivery };
