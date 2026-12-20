
export const HookEvent = {
  SessionStart: "session_start",
  SessionQuestion: "session_question",
  SessionApproval: "session_approval",
  SessionEnd: "session_end",
  Setup: "setup",
  UserPromptSubmit: "user_prompt_submit",
  UserPromptExpansion: "user_prompt_expansion",
  Stop: "stop",
  StopFailure: "stop_failure",
  PreToolUse: "pre_tool_use",
  PermissionRequest: "permission_request",
  PermissionDenied: "permission_denied",
  PostToolUse: "post_tool_use",
  PostToolUseFailure: "post_tool_use_failure",
  PostToolBatch: "post_tool_batch",
  SubagentStart: "subagent_start",
  SubagentQuestion: "subagent_question",
  SubagentEnd: "subagent_end",
  SubagentStop: "subagent_stop",
  TaskCreated: "task_created",
  TaskCompleted: "task_completed",
  TeammateIdle: "teammate_idle",
  PreCompact: "pre_compact",
  PostCompact: "post_compact",
  InstructionsLoaded: "instructions_loaded",
  PreModelSwitch: "pre_model_switch",
  PostModelSwitch: "post_model_switch",
  ConfigChange: "config_change",
  CwdChanged: "cwd_changed",
  DirectoryAdded: "directory_added",
  FileChanged: "file_changed",
  WorktreeCreate: "worktree_create",
  WorktreeRemove: "worktree_remove",
  Notification: "notification",
  MessageDisplay: "message_display",
  Elicitation: "elicitation",
  ElicitationResult: "elicitation_result",
} as const;
export type HookEventName = (typeof HookEvent)[keyof typeof HookEvent];

export const HOOK_EVENT_NAMES: readonly HookEventName[] = Object.values(HookEvent);

const NAMES: ReadonlySet<string> = new Set(HOOK_EVENT_NAMES);

export const HOOK_EVENT_ALIASES: Readonly<Record<string, HookEventName>> = Object.fromEntries(Object.entries(HookEvent));

export function hookEventName(input: string): HookEventName | null {
  if (NAMES.has(input)) {
    return input as HookEventName;
  }
  return HOOK_EVENT_ALIASES[input] ?? null;
}

export function requireHookEvent(input: string): HookEventName {
  const name = hookEventName(input);
  if (name === null) {
    throw new Error(`${JSON.stringify(input)} is not a hook event; the names are ${HOOK_EVENT_NAMES.join(", ")} (or their PascalCase aliases)`);
  }
  return name;
}
