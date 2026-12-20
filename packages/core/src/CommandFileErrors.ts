export const CommandFileErrorCode = {
  Invalid: "command_invalid",
  Exists: "command_exists",
  ReadOnly: "command_read_only",
  NotConfigured: "commands_not_configured",
} as const;
export type CommandFileErrorCode = (typeof CommandFileErrorCode)[keyof typeof CommandFileErrorCode];
