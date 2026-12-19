/**
 * What a `client` command asks of the app: the app maps each id to what it does (open a view, change a view setting). Spelled once here;
 * `commands.run` returns the id as `client_action`, and `commands.list` shows it. docs/COMMANDS.md lists what each means.
 */
export const ClientAction = {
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
export type ClientAction = (typeof ClientAction)[keyof typeof ClientAction];
