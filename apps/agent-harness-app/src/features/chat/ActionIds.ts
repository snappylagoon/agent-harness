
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
  OpenSubagents: "open_subagents",
  /** Compatibility for existing commands and plugin actions. */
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
