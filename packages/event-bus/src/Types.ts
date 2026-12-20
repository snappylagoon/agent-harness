
// A base package the desktop app bundles: it imports no engine package (their indexes pull Node-only code into the browser build), so these four
// strings are copies of AiAgentEventKind and SessionEventKind; tests/event-bus/Types.test.ts fails when a copy drifts (ratchet exception, eventKind).

/** Every event type the host publishes (EVENT_BUS_PLAN section 7). The one home of these strings: import, never retype. */
export const EventType = {
  BrowserActionChanged: "browser.action_changed",
  BrowserGrantChanged: "browser.grant_changed",
  /** A page shows a login wall and waits for the person; `data` is `{ session_id, page_id, origin, epoch }`. */
  BrowserLoginWallDetected: "browser.login_wall_detected",
  /** The person handed the page back to the agent; same `data`. */
  BrowserPersonResumed: "browser.person_resumed",
  ComputerActionChanged: "computer.action_changed",
  ComputerGrantChanged: "computer.grant_changed",
  /** The person has the granted window (took it over, or an elevated window got focus); `data` is `{ session_id, target_id, reason, epoch }`. */
  ComputerTakeoverDetected: "computer.takeover_detected",
  /** The person handed the window back to the agent; same `data`. */
  ComputerPersonResumed: "computer.person_resumed",
  AutomationScriptChanged: "automation.script_changed",
  AutomationRunChanged: "automation.run_changed",
  AutomationGrantChanged: "automation.grant_changed",
  AutomationArtifactChanged: "automation.artifact_changed",
  /** App-local command only; never publish on the durable host stream. */
  UiWorkspaceNavigationRequested: "ui.workspace_navigation_requested",
  /** Trusted native controller requests an existing app-local action; never a durable host event. */
  UiNativeShellCommandRequested: "ui.native_shell_command_requested",
  ProjectCreated: "project.created",
  ProjectUpdated: "project.updated",
  ProjectDeleted: "project.deleted",
  SessionProjectChanged: "session.project_changed",
  /** A chat's folder list, or its project-folders flag, changed; `data` is `SessionFoldersChangedData` (`{ session_id }`). */
  SessionFoldersChanged: "session.folders_changed",
  /** The library of folders (the host's folder file) changed; `data` is `{}`. */
  WorkspaceFoldersChanged: "workspace.folders_changed",
  /** A task folder was made (every repo ready); `data` is `TaskFolderFactData`. Published after the disk and git work settles. */
  TaskFolderCreated: "task_folder.created",
  /** A task folder was removed; `data` is `TaskFolderRemovedData`. Published only after the removal succeeded. */
  TaskFolderRemoved: "task_folder.removed",
  /** The branch or phase of an existing task folder changed; `data` is `TaskFolderFactData`. */
  TaskFolderChanged: "task_folder.changed",
  /** The git worktrees of a project's repos changed outside the app (made, removed, locked or moved by git, an editor or another tool); `data` is `{ project_id }`. */
  ProjectWorktreesChanged: "project.worktrees_changed",
  /** A repo folder of a project (or one of its task folders) was switched to another git branch (`projects.branches.switch`): `data` is `{ project_id, workspace, repo, from, to }` (`workspace` is null for the project root; `from` and `to` are null on a detached head). A client refetches the branch list. */
  ProjectBranchSwitched: "project.branch_switched",
  SessionCreated: "session.created",
  SessionUpdated: "session.updated",
  SessionDeleted: "session.deleted",
  SessionQuestionAsked: "session.question_asked",
  SessionApprovalAsked: "session.approval_asked",
  SessionHookObserved: "session.hook_observed",
  SessionHookScriptChanged: "notification.hook_script_changed",
  TurnStarted: "turn.started",
  TurnEnded: "turn.ended",
  TurnFailed: "turn.failed",
  TurnCancelled: "turn.cancelled",
  TurnWaiting: "turn.waiting",
  /** A repo folder of a session was switched to another git branch (`sessions.branches.switch`): `data` is `{ session_id, repo, from, to }` (`from` and `to` are null on a detached head). A client refetches the branch list. */
  SessionBranchSwitched: "session.branch_switched",
  /** The snapshot of the folder after a turn is taken: `data` is `{ session_id, turn_id, files }`. */
  TurnChangesRecorded: "turn_changes.recorded",
  /** A turn's file changes were undone (the audit record): `data` is `{ session_id, turn_id, after, files, caller }`. */
  TurnChangesUndone: "turn_changes.undone",
  JobStarted: "job.started",
  JobFinished: "job.finished",
  JobFailed: "job.failed",
  DelegateStarted: "delegate.started",
  DelegateFinished: "delegate.finished",
  ApprovalAsked: "approval.asked",
  ApprovalSettled: "approval.settled",
  MemoryChanged: "memory.changed",
  /** A custom tool group was written or removed: `data` is `{ group_id }`, ids only; no session, so no tenant (host-wide). */
  ToolGroupsChanged: "tool_groups.changed",
  /** A script tool, or a skill that may link to one, changed: `data` is `{ name, scope, op }` (names only; `name` and `scope` are null for a skills change that names no tool); no session, so no tenant (host-wide). */
  ScriptToolsChanged: "script_tools.changed",
  /** A browser access profile was written or removed: `data` is `{ profile_id }`, ids only; no session, so no tenant (host-wide). */
  BrowserProfilesChanged: "browser_profiles.changed",
  /** A computer access profile was written or removed: `data` is `{ profile_id }`, ids only; no session, so no tenant (host-wide). */
  ComputerProfilesChanged: "computer_profiles.changed",
  UiPluginInstalled: "ui_plugin.installed",
  UiPluginRemoved: "ui_plugin.removed",
  UiPluginChanged: "ui_plugin.changed",
  PluginEnabled: "plugin.enabled",
  PluginDisabled: "plugin.disabled",
  /** One fact of a plugin's audit trail (a grant change, a refused use, a use of a sensitive capability, a kill, a safe mode change): `data` is a `PluginAuditPayload`. Written by the host only; never public metadata. */
  PluginAudit: "plugin.audit",
  NotificationCreated: "notification.created",
  NotificationSeen: "notification.seen",
  WebhookDeliveryFailed: "webhook.delivery_failed",
  /** The host drained and is about to be replaced: `data` is `{ reason, pending_swap? }` (ids and small state only). */
  HostRestarting: "host.restarting",
  SelfEditApprovalRequested: "self_edit.approval_requested",
  SelfEditJobChanged: "self_edit.job_changed",
  SelfEditApprovalAnswered: "self_edit.approval_answered",
  /** An issue was created: ids and small state only. */
  IssueCreated: "issue.created",
  /** An issue's fields or state changed. */
  IssueUpdated: "issue.updated",
  /** A comment was added to an issue. */
  IssueCommented: "issue.commented",
  /** An issue's assignee changed. */
  IssueAssigned: "issue.assigned",
  /** The people of a project (its members) changed. */
  ProjectPeopleChanged: "project.people_changed",
  /** A cancel of a running turn was requested (the request, not the end: `turn.cancelled` is the fact). */
  TurnCancelRequested: "turn.cancel_requested",
  /** A running turn was steered with a new message. */
  TurnSteered: "turn.steered",
  /** The queue of turns waiting on a session changed. */
  TurnQueueChanged: "turn_queue.changed",
  /** A subscription harness changed availability (a `harnesses.status` probe, or the re-probe after a sign-in terminal ended): `data` is `{ harness_id, state, previous_state, probe_id }` (`previous_state` is null on the first probe; ids and small state only); host-wide, no session. */
  HarnessAvailabilityChanged: "harness.availability_changed",
  /** A person claimed a pending approval. */
  ApprovalClaimed: "approval.claimed",
  /** A claim on a pending approval was released. */
  ApprovalReleased: "approval.released",
} as const;

export type EventTypeName = (typeof EventType)[keyof typeof EventType];

/** Who acted, as `actor_kind` in an event's data (`emitEvent` option `actor`). Copies of IssueActorKind (person, agent) plus the system; tests/event-bus/Types.test.ts checks them. */
export const EventActorKind = { Person: "person", Agent: "agent", System: "system" } as const;
export type EventActorKind = (typeof EventActorKind)[keyof typeof EventActorKind];

/** What a `plugin.audit` event records (docs/PLUGIN_CAPABILITIES.md, "Audit"). */
export const PluginAuditKind = { GrantTransition: "grant_transition", CapabilityDenied: "capability_denied", SensitiveUse: "sensitive_use", Kill: "kill", SafeMode: "safe_mode", CommunityGate: "community_gate" } as const;
export type PluginAuditKind = (typeof PluginAuditKind)[keyof typeof PluginAuditKind];

/** The `data` of a `plugin.audit` event (snake_case on the wire). Values are small facts and hashes: never a secret, a prompt or an argument. */
export interface PluginAuditPayload {
  readonly kind: PluginAuditKind;
  readonly plugin: string;
  /** The capability wire string, or an empty string when the fact is about the plugin as a whole (a kill). */
  readonly capability: string;
  /** The trust tier of the plugin when the fact happened. */
  readonly tier: string;
  /** The bundle hash of the plugin's code when the fact happened. */
  readonly code_hash: string;
  /** Who acted: a person id, the bundled grantor, or `system`. */
  readonly actor: string;
  /** Epoch milliseconds. */
  readonly at: number;
  /** For a grant change: a hash of the record before and after. */
  readonly before_hash?: string;
  readonly after_hash?: string;
}

/** The type of an inbound webhook event: `external.<name>.received`. */
export function externalEventType(name: string): string {
  return `external.${name}.received`;
}

/** The prefix of a plugin collection change wake: `plugin.<plugin>.<collection>.<op>` has four segments (`plugin.enabled` has two). */
export const PLUGIN_DATA_EVENT_PREFIX = "plugin.";

/** The type of a plugin collection change wake (docs/PLUGIN_DATA.md): `plugin.<plugin>.<collection>.<op>`, op one of `create|update|delete`. */
export function pluginDataEventType(plugin: string, collection: string, op: string): string {
  return `${PLUGIN_DATA_EVENT_PREFIX}${plugin}.${collection}.${op}`;
}

/** The `source` of an event a plugin published: `plugin:<id>`. The host stamps it; a plugin never sets it. */
export const PLUGIN_EVENT_SOURCE_PREFIX = "plugin:";

/** Plugin ids that are the second segment of a host event (`plugin.enabled`, `plugin.disabled`), so a plugin of that id would forge them. */
export const RESERVED_PLUGIN_EVENT_IDS: readonly string[] = ["enabled", "disabled"];

/** The collection change ops of a plugin data wake. A four-segment plugin event ending in one of them would forge a wake. */
const PLUGIN_DATA_WAKE_OPS: readonly string[] = ["create", "update", "delete"];

export function pluginEventSource(pluginId: string): string {
  return `${PLUGIN_EVENT_SOURCE_PREFIX}${pluginId}`;
}

/** The prefix of every event of one plugin: `plugin.<id>.`. */
export function pluginEventPrefix(pluginId: string): string {
  return `${PLUGIN_DATA_EVENT_PREFIX}${pluginId}.`;
}

export type PluginEventCheck = { ok: true } | { ok: false; reason: string };

/**
 * Whether `pluginId` may publish an event of `type`: the type is `plugin.<id>.<one or more segments>`, has no wildcard and no empty
 * segment, the id is not reserved, and a four-segment type does not end in `create|update|delete` (it would look like a data wake).
 */
export function checkPluginEventType(pluginId: string, type: string): PluginEventCheck {
  if (pluginId === "" || pluginId.includes(".") || /[*]/.test(pluginId)) {
    return { ok: false, reason: `plugin id "${pluginId}" is not a valid event id` };
  }
  if (RESERVED_PLUGIN_EVENT_IDS.includes(pluginId)) {
    return { ok: false, reason: `plugin id "${pluginId}" is reserved` };
  }
  if (type.includes("*")) {
    return { ok: false, reason: "a published type has no wildcard" };
  }
  const prefix = pluginEventPrefix(pluginId);
  if (!type.startsWith(prefix)) {
    return { ok: false, reason: `the type must start with "${prefix}"` };
  }
  const rest = type.slice(prefix.length).split(".");
  if (rest.some((segment) => segment === "")) {
    return { ok: false, reason: "the type needs at least one segment after the prefix and no empty segment" };
  }
  if (rest.length === 2 && PLUGIN_DATA_WAKE_OPS.includes(rest[1] as string)) {
    return { ok: false, reason: "a four-segment type ending in create, update or delete is a plugin data wake" };
  }
  return { ok: true };
}

/** A problem with a subscribe topic (the `matchTopic` syntax), or null: no empty segment, `**` only as the last segment. */
export function pluginSubscribeTopicProblem(topic: string): string | null {
  const parts = topic.split(".");
  if (topic === "" || parts.some((part) => part === "")) {
    return "a topic has no empty segment";
  }
  if (parts.some((part, i) => part.includes("*") && part !== "*" && part !== "**") || parts.indexOf("**") !== -1 && parts.indexOf("**") !== parts.length - 1) {
    return "`*` is a whole segment and `**` only the last";
  }
  return null;
}
