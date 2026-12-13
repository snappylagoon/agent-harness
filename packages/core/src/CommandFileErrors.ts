/**
 * What a request to read, write, import or export a user's prompt command file is refused with (docs/COMMANDS.md, "Writing, importing and exporting"). The
 * host and the protocol share these words, so they are spelled once here. Each is a row of the protocol's error table (`packages/protocol/src/wire/Errors.ts`).
 * A command that is not there is `command_not_found` (`CommandErrorCode.NotFound`).
 */
export const CommandFileErrorCode = {
  /** The text is not a command file this host accepts (it does not parse, has no body, a bad name or argument, or asks for something a user file may not): nothing was written. */
  Invalid: "command_invalid",
  /** A new command named a name another command already has. */
  Exists: "command_exists",
  /** The command is not a file in the user's commands folder (a built-in, a plugin's or a working folder's command): it cannot be changed or removed. */
  ReadOnly: "command_read_only",
  /** The host keeps no folder of user commands (`commandsDir`). */
  NotConfigured: "commands_not_configured",
} as const;
export type CommandFileErrorCode = (typeof CommandFileErrorCode)[keyof typeof CommandFileErrorCode];
