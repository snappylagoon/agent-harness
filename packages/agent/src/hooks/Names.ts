/**
 * The names of the hook events: the one home of their spelling (`docs/HOOKS.md`).
 *
 * The wire value is snake_case (`pre_tool_use`), as every wire enum is. The constant's key is the PascalCase name the hook
 * model of other harnesses writes (`PreToolUse`), and the same key is the alias a configuration may use on input: one
 * deterministic mapping, derived from this table, so a hook file written for another harness still loads.
 */

export const HookEvent = {
  // session
  SessionStart: "session_start",
  SessionQuestion: "session_question",
  SessionApproval: "session_approval",
  SessionEnd: "session_end",
  Setup: "setup",
  // prompt and turn
  UserPromptSubmit: "user_prompt_submit",
  UserPromptExpansion: "user_prompt_expansion",
  Stop: "stop",
  StopFailure: "stop_failure",
  // tool calls
  PreToolUse: "pre_tool_use",
  PermissionRequest: "permission_request",
  PermissionDenied: "permission_denied",
  PostToolUse: "post_tool_use",
  PostToolUseFailure: "post_tool_use_failure",
  PostToolBatch: "post_tool_batch",
  // subagents and tasks
  SubagentStart: "subagent_start",
  SubagentQuestion: "subagent_question",
  SubagentEnd: "subagent_end",
  SubagentStop: "subagent_stop",
  TaskCreated: "task_created",
  TaskCompleted: "task_completed",
  TeammateIdle: "teammate_idle",
  // context and memory
  PreCompact: "pre_compact",
  PostCompact: "post_compact",
  InstructionsLoaded: "instructions_loaded",
  // models
  PreModelSwitch: "pre_model_switch",
  PostModelSwitch: "post_model_switch",
  // environment
  ConfigChange: "config_change",
  CwdChanged: "cwd_changed",
  DirectoryAdded: "directory_added",
  FileChanged: "file_changed",
  WorktreeCreate: "worktree_create",
  WorktreeRemove: "worktree_remove",
  // user interaction
  Notification: "notification",
  MessageDisplay: "message_display",
  Elicitation: "elicitation",
  ElicitationResult: "elicitation_result",
} as const;
export type HookEventName = (typeof HookEvent)[keyof typeof HookEvent];

/** Every wire name, in the order of the table above. */
export const HOOK_EVENT_NAMES: readonly HookEventName[] = Object.values(HookEvent);

const NAMES: ReadonlySet<string> = new Set(HOOK_EVENT_NAMES);

/** The PascalCase spellings accepted on input, each to its wire name: `PreToolUse` is `pre_tool_use`. */
export const HOOK_EVENT_ALIASES: Readonly<Record<string, HookEventName>> = Object.fromEntries(Object.entries(HookEvent));

/** The wire name of `input`, which is a wire name or an alias; `null` when it is neither. */
export function hookEventName(input: string): HookEventName | null {
  if (NAMES.has(input)) {
    return input as HookEventName;
  }
  return HOOK_EVENT_ALIASES[input] ?? null;
}

/** As `hookEventName`, refusing a name that is not one, with the way out. */
export function requireHookEvent(input: string): HookEventName {
  const name = hookEventName(input);
  if (name === null) {
    throw new Error(`${JSON.stringify(input)} is not a hook event; the names are ${HOOK_EVENT_NAMES.join(", ")} (or their PascalCase aliases)`);
  }
  return name;
}
