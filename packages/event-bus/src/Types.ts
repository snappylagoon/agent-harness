

export const EventType = {
  BrowserActionChanged: "browser.action_changed",
  BrowserGrantChanged: "browser.grant_changed",
  BrowserLoginWallDetected: "browser.login_wall_detected",
  BrowserPersonResumed: "browser.person_resumed",
  ComputerActionChanged: "computer.action_changed",
  ComputerGrantChanged: "computer.grant_changed",
  ComputerTakeoverDetected: "computer.takeover_detected",
  ComputerPersonResumed: "computer.person_resumed",
  AutomationScriptChanged: "automation.script_changed",
  AutomationRunChanged: "automation.run_changed",
  AutomationGrantChanged: "automation.grant_changed",
  AutomationArtifactChanged: "automation.artifact_changed",
  UiWorkspaceNavigationRequested: "ui.workspace_navigation_requested",
  UiNativeShellCommandRequested: "ui.native_shell_command_requested",
  ProjectCreated: "project.created",
  ProjectUpdated: "project.updated",
  ProjectDeleted: "project.deleted",
  SessionProjectChanged: "session.project_changed",
  SessionSummaryStored: "session.summary_stored",
  SessionFoldersChanged: "session.folders_changed",
  WorkspaceFoldersChanged: "workspace.folders_changed",
  TaskFolderCreated: "task_folder.created",
  TaskFolderRemoved: "task_folder.removed",
  TaskFolderChanged: "task_folder.changed",
  ProjectWorktreesChanged: "project.worktrees_changed",
  ProjectBranchSwitched: "project.branch_switched",
  GitWorkingTreeChanged: "git.working_tree_changed",
  ForgePrChanged: "forge.pr_changed",
  ForgeIssuesChanged: "forge.issues_changed",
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
  TurnActivityChanged: "turn.activity_changed",
  TurnWaiting: "turn.waiting",
  SessionBranchSwitched: "session.branch_switched",
  TurnChangesRecorded: "turn_changes.recorded",
  TurnChangesUndone: "turn_changes.undone",
  JobStarted: "job.started",
  JobFinished: "job.finished",
  JobFailed: "job.failed",
  TimerCreated: "timer.created",
  TimerUpdated: "timer.updated",
  AssignmentStarted: "assignment.started",
  AssignmentFinished: "assignment.finished",
  /** @deprecated Retained for legacy publishers, subscribers and stored replay. */
  DelegateStarted: "delegate.started",
  DelegateFinished: "delegate.finished",
  ProcessStarted: "process.started",
  ProcessExited: "process.exited",
  ApprovalAsked: "approval.asked",
  ApprovalSettled: "approval.settled",
  MemoryChanged: "memory.changed",
  ToolGroupsChanged: "tool_groups.changed",
  ScriptToolsChanged: "script_tools.changed",
  BrowserProfilesChanged: "browser_profiles.changed",
  ComputerProfilesChanged: "computer_profiles.changed",
  UiPluginInstalled: "ui_plugin.installed",
  UiPluginRemoved: "ui_plugin.removed",
  UiPluginChanged: "ui_plugin.changed",
  PluginEnabled: "plugin.enabled",
  PluginDisabled: "plugin.disabled",
  PluginAudit: "plugin.audit",
  EmbeddingChanged: "embedding.changed",
  SystemPromptChanged: "system_prompt.changed",
  NotificationCreated: "notification.created",
  NotificationSeen: "notification.seen",
  WebhookDeliveryFailed: "webhook.delivery_failed",
  HostRestarting: "host.restarting",
  SelfEditApprovalRequested: "self_edit.approval_requested",
  SelfEditJobChanged: "self_edit.job_changed",
  SelfEditApprovalAnswered: "self_edit.approval_answered",
  LabelsChanged: "labels.changed",
  IssueCreated: "issue.created",
  IssueUpdated: "issue.updated",
  IssueMilestoneChanged: "issue.milestone_changed",
  IssueCommented: "issue.commented",
  IssueAssigned: "issue.assigned",
  ProjectPeopleChanged: "project.people_changed",
  TurnCancelRequested: "turn.cancel_requested",
  TurnSteered: "turn.steered",
  TurnUsageChanged: "turn.usage_changed",
  TurnQueueChanged: "turn_queue.changed",
  HarnessAccountUsageChanged: "harness.account_usage_changed",
  HarnessAvailabilityChanged: "harness.availability_changed",
  ApprovalClaimed: "approval.claimed",
  ApprovalReleased: "approval.released",
} as const;

export type EventTypeName = (typeof EventType)[keyof typeof EventType];

export const EventActorKind = { Person: "person", Agent: "agent", System: "system" } as const;
export type EventActorKind = (typeof EventActorKind)[keyof typeof EventActorKind];

export const PluginAuditKind = { GrantTransition: "grant_transition", CapabilityDenied: "capability_denied", SensitiveUse: "sensitive_use", Kill: "kill", SafeMode: "safe_mode", CommunityGate: "community_gate" } as const;
export type PluginAuditKind = (typeof PluginAuditKind)[keyof typeof PluginAuditKind];

export interface PluginAuditPayload {
  readonly kind: PluginAuditKind;
  readonly plugin: string;
  readonly capability: string;
  readonly tier: string;
  readonly code_hash: string;
  readonly actor: string;
  readonly at: number;
  readonly before_hash?: string;
  readonly after_hash?: string;
}

export function externalEventType(name: string): string {
  return `external.${name}.received`;
}

export const PLUGIN_DATA_EVENT_PREFIX = "plugin.";

export function pluginDataEventType(plugin: string, collection: string, op: string): string {
  return `${PLUGIN_DATA_EVENT_PREFIX}${plugin}.${collection}.${op}`;
}

export const PLUGIN_EVENT_SOURCE_PREFIX = "plugin:";

export const RESERVED_PLUGIN_EVENT_IDS: readonly string[] = ["enabled", "disabled"];

const PLUGIN_DATA_WAKE_OPS: readonly string[] = ["create", "update", "delete"];

export function pluginEventSource(pluginId: string): string {
  return `${PLUGIN_EVENT_SOURCE_PREFIX}${pluginId}`;
}

export function pluginEventPrefix(pluginId: string): string {
  return `${PLUGIN_DATA_EVENT_PREFIX}${pluginId}.`;
}

export type PluginEventCheck = { ok: true } | { ok: false; reason: string };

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

/** Data of `git.working_tree_changed`: the target of the call (`session_id`, or `project_id` with `workspace`) and the repo folder. */
export interface GitWorkingTreeChangedPayload {
  readonly repo: string;
  readonly session_id?: string;
  readonly project_id?: string;
  readonly workspace?: string | null;
}

/** Data of `forge.pr_changed` and `forge.issues_changed`: the repo folder, the provider id, the pull request number (PR events) and a revision that only grows per watch. */
export interface ForgeChangedPayload {
  readonly repo: string;
  readonly provider: string;
  readonly number?: number;
  readonly revision: number;
}
