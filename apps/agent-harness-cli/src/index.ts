// The public entry of the CLI app: the program as a function (tests and embedders), and the pieces its table is made of.
export { main } from "./Main";
export { COMMANDS, findCommand } from "./Table";
export { Flags, UsageError, parseArgs } from "./Args";
export type { FlagSpec, Parsed } from "./Args";
export type { Command, Context } from "./Command";
export { EXIT, classOf, exitCodeOf } from "./Exit";
export type { ExitClass } from "./Exit";
export { IN_FLAG, OUT_FLAG, readInput, readInputBytes, readJsonInput, writeOutput } from "./Input";
export { WATCH_FLAGS, watch } from "./Watch";
export type { WatchEvent, WatchOptions } from "./Watch";
export { processIo } from "./Io";
export type { Connection, Io } from "./Io";
export { completionScript } from "./Completion";
export { configPath } from "./ConfigFile";
export { resolveSettings, redactor } from "./Settings";
export type { ConfigFile, Settings } from "./Settings";
export { VERSION } from "./Version";
