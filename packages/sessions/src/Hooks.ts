/**
 * The session layer's part of the hook bridge (`docs/HOOKS.md`).
 *
 * The loop's events become hook events inside the agent (`HookBridge`). The two session events are made here, because only
 * this layer knows them: `session_start` from the `session.created` a first turn writes before its loop begins, and
 * `session_end` from a session that is closed or deleted, outside any turn. `session.state_changed` is not an end: a turn that
 * waits for a person changes the state to `suspended`.
 */

import { isDeepStrictEqual } from "node:util";

import { HOOK_DEFAULT_TENANT, HookDecisionKind, HookEvent, HookKind, TurnHooks } from "@agent-harness/agent";
import { AiErrorCode, AiMessageSchema, TextSourceKind, aiMessageModelText } from "@agent-harness/core";
import type { AiMessage } from "@agent-harness/core";
import { SessionRefused } from "./Errors";
import type { HookDispatcher, HookFields, HookRunScope } from "@agent-harness/agent";
import { SessionEventKind } from "./Events";
import type { TraceEvent } from "./Events";
import type { SessionFile } from "./records/File";
import type { Session } from "./records/Session";
import { SUBAGENT_SESSION_TYPE } from "./services/SessionSubAgents";
import type { SessionEnv } from "./services/Support";

type Created = Extract<TraceEvent, { readonly kind: typeof SessionEventKind.SessionCreated }>;

/** The fields of `session_start` from the `session.created` event. */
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

/**
 * Collects what the session layer wrote before the loop began that is a hook event, as a sink of the turn's session events;
 * the run fires them once its own event sink exists (`HookRunScope.events`), so their invocations are on the turn's record.
 */
export class SessionHookEvents {
  private readonly before: { event: string; fields: HookFields }[] = [];

  readonly sink = (event: TraceEvent): void => {
    if (event.kind === SessionEventKind.SessionCreated) {
      this.before.push({ event: HookEvent.SessionStart, fields: sessionStartFields(event) });
    }
  };

  /** What the run is told: the session, its tenant, and what happened before the loop. */
  scope(session: Session): HookRunScope {
    // a delegate's session: its exit is guarded by `subagent_stop`, with the lead's ids in the payload
    const delegate =
      session.sessionType === SUBAGENT_SESSION_TYPE && session.parentSessionId !== null
        ? { name: session.agentRef, parentSessionId: session.parentSessionId, parentTurnId: session.parentTurnId }
        : null;
    return { sessionId: session.id, tenant: session.tenant, delegate, events: [...this.before] };
  }
}

/** A session was closed or deleted: fire `session_end`, queued, outside any turn. Does nothing without hooks. */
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

/** What happened to a file: the wire values of `file_changed.change`. */
export type FileChange = "attached" | "deleted" | "ingested" | "ingest_failed" | "ingest_unsupported";

/** The characters of a file's sha256 a hook payload carries: enough to tell files apart, never the content. */
export const FILE_HASH_PREFIX = 12;

/** A file changed: fire `file_changed`, queued, outside any turn. Never carries contents. Does nothing without hooks. */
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

/** What a worktree event names: the project, the repo, the branch and the path. */
export type WorktreeChange = {
  readonly projectId: string;
  readonly repo: string;
  readonly branch: string | null;
  readonly path: string;
};

/**
 * A task folder worktree was created or removed: fire `worktree_create` or `worktree_remove`, queued. It has no session, so the
 * context has `sessionId` and `turnId` null. Does nothing without a dispatcher.
 */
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

/** A delegate's child session and turn exist: fire `subagent_start` in the child's scope, queued. Does nothing without hooks. */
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
    readonly budget: { readonly maxSteps?: number; readonly maxSeconds?: number };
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

/** Observe a committed delivery in the receiving parent's scope. */
export function emitDelegateDelivery(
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

/**
 * `user_prompt_submit`: the gate on a person's message, before it is stored as a request. The hooks see the text parts (after
 * the host's screen and the redactor) and each file's name and media type, never bytes. A `block` is a `SessionRefused`
 * (`hook_blocked`); `ask` is a `block` saying approval is needed, because the send path has no person to ask. A modified
 * prompt replaces the text parts (the first text part is the prompt, the other text parts go; files stay), and added context
 * follows as a text part. Returns the message unchanged when there is no dispatcher or no hook decided anything.
 */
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
    // the rewrite replaces the text the model reads: the typed text, or a command's expansion (the line typed for it, a skill body and the rest stay)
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

/** The layers a `config_change` names. */
export const ConfigLayer = {
  Session: "session",
  SessionType: "session_type",
  Deployment: "deployment",
  PluginRegistry: "plugin_registry",
} as const;

/** The dotted paths of the leaves of a plain object (arrays and other values are leaves). */
function leafPaths(value: unknown, prefix: string, into: Map<string, unknown>): void {
  if (typeof value === "object" && value !== null && !Array.isArray(value) && !(value instanceof Date)) {
    // an empty object holds no key: a map that lost its last entry shows that entry as gone
    for (const [key, inner] of Object.entries(value)) {
      leafPaths(inner, prefix === "" ? key : `${prefix}.${key}`, into);
    }
    return;
  }
  into.set(prefix, value);
}

/** The dotted paths whose value differs between two plain objects: the KEYS only, never a value. Sorted. */
export function changedKeys(before: unknown, after: unknown): string[] {
  const left = new Map<string, unknown>();
  const right = new Map<string, unknown>();
  leafPaths(before ?? {}, "", left);
  leafPaths(after ?? {}, "", right);
  const keys = new Set([...left.keys(), ...right.keys()]);
  keys.delete("");
  return [...keys].filter((key) => !isDeepStrictEqual(left.get(key), right.get(key))).sort();
}

/**
 * A setting was written: fire `config_change` once for the write, outside any turn. It names the layer, the target and the
 * dotted KEYS that changed, never a value (a setting can hold a secret). Does nothing without hooks or without keys.
 */
export function emitConfigChange(
  env: Pick<SessionEnv, "hooks" | "clock">,
  change: {
    readonly layer: string;
    readonly targetId: string;
    readonly keys: readonly string[];
    readonly sessionId?: string | null;
    readonly tenant?: string;
    readonly sessionType?: string | null;
    /** The version a restore put back: explicit, set only by a restore (never inferred from the content). */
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
