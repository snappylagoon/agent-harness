// THE ONE LIST of client action ids (docs/COMMANDS.md). The handlers are in ./ClientActions.ts (an exhaustive table over these ids); the engine's own
// list is packages/plugin-commands/src/ClientActions.ts, which the app cannot import (tests/app/ClientActions.test.ts keeps them equal).

export const ClientActionId = {
  NewSession: "new_session",
  EditLastMessage: "edit_last_message",
  OpenSession: "open_session",
  OpenQueue: "open_queue",
  OpenContext: "open_context",
  OpenCost: "open_cost",
  OpenUsage: "open_usage",
  OpenSettings: "open_settings",
  OpenMemory: "open_memory",
  OpenLabels: "open_labels",
  AttachFiles: "attach_files",
  OpenFiles: "open_files",
  OpenWorkspace: "open_workspace",
  OpenDelegates: "open_delegates",
  OpenSkills: "open_skills",
  OpenTools: "open_tools",
  OpenPlugins: "open_plugins",
  OpenTrace: "open_trace",
  OpenDoctor: "open_doctor",
  ExplainSetting: "explain_setting",
  ShowHelp: "show_help",
  SetTheme: "set_theme",
  ToggleSidebar: "toggle_sidebar",
  ShowVersion: "show_version",
  TestChatMessages: "test_chat_messages",
  OpenSearch: "open_search",
} as const;
export type ClientActionId = (typeof ClientActionId)[keyof typeof ClientActionId];

const IDS: readonly string[] = Object.values(ClientActionId);
export const isClientActionId = (value: string): value is ClientActionId => IDS.includes(value);

/**
 * The subset a plugin manifest may name in an `app` action (the contract's `UI_APP_ACTIONS`; tests/app/UiManifest.test.ts keeps them equal).
 * A short list on purpose: no act that needs the composer, a theme or a sidebar in hand.
 */
export const MANIFEST_ACTIONS: readonly ClientActionId[] = [
  ClientActionId.NewSession,
  ClientActionId.OpenSession,
  ClientActionId.OpenSettings,
  ClientActionId.OpenMemory,
  ClientActionId.OpenLabels,
  ClientActionId.OpenCost,
  ClientActionId.OpenUsage,
  ClientActionId.OpenFiles,
  ClientActionId.OpenTrace,
  ClientActionId.OpenSearch,
  ClientActionId.OpenSkills,
  ClientActionId.OpenTools,
  ClientActionId.OpenPlugins,
  ClientActionId.ShowHelp,
];

export const isManifestAction = (value: string): boolean => MANIFEST_ACTIONS.some((id) => id === value);
