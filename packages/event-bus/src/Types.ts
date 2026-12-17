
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
  /** A task folder was made (every repo ready); `data` is `TaskFolderFactData`. Published after the disk and git work settles. */
  TaskFolderCreated: "task_folder.created",
  /** A task folder was removed; `data` is `TaskFolderRemovedData`. Published only after the removal succeeded. */
  TaskFolderRemoved: "task_folder.removed",
  /** The branch or phase of an existing task folder changed; `data` is `TaskFolderFactData`. */
  TaskFolderChanged: "task_folder.changed",
  /** The git worktrees of a project's repos changed outside the app (made, removed, locked or moved by git, an editor or another tool); `data` is `{ project_id }`. */
  ProjectWorktreesChanged: "project.worktrees_changed",
  SessionCreated: "session.created",
  SessionUpdated: "session.updated",
  SessionDeleted: "session.deleted",
  TurnStarted: "turn.started",
  TurnEnded: "turn.ended",
  TurnFailed: "turn.failed",
  TurnCancelled: "turn.cancelled",
  TurnWaiting: "turn.waiting",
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
  UiPluginInstalled: "ui_plugin.installed",
  UiPluginRemoved: "ui_plugin.removed",
  UiPluginChanged: "ui_plugin.changed",
  PluginEnabled: "plugin.enabled",
  PluginDisabled: "plugin.disabled",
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
