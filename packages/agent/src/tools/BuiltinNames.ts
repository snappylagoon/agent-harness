/**
 * The names of the built-in tools: the one place they are spelled (`Builtin.ts` registers them, the host and the tests import them).
 *
 * `DEFAULT_BUILTIN_TOOLS` is what `builtinTools` serves when it is not told which: `bash`, and nothing else. The file tools, `http_get` and
 * `current_time` are still built, and a caller lists them in `tools` (the row's `tools` option) to have them.
 */
export const BuiltinTool = {
  Bash: "bash",
  CurrentTime: "current_time",
  FileRead: "file_read",
  FileWrite: "file_write",
  MoveFile: "move_file",
  Grep: "grep",
  Glob: "glob",
  HttpGet: "http_get",
  LogRead: "log_read",
  ProcessStart: "process_start",
  ProcessStop: "process_stop",
  ProcessList: "process_list",
  ProcessStatus: "process_status",
  CandidateStart: "candidate_start",
  CandidateStop: "candidate_stop",
  CandidateStatus: "candidate_status",
  CandidateLogs: "candidate_logs",
  CandidateCall: "candidate_call",
  CandidateView: "candidate_view",
  TerminalOpen: "terminal_open",
  TerminalList: "terminal_list",
  TerminalRead: "terminal_read",
  TerminalSend: "terminal_send",
  TerminalWait: "terminal_wait",
  TerminalRun: "terminal_run",
} as const;
export type BuiltinTool = (typeof BuiltinTool)[keyof typeof BuiltinTool];

/** The `op` of `file_read`: the files and folders of a folder, the text of a file, the picture of an image file. */
export const FileReadOp = { List: "list", Read: "read", Image: "image" } as const;
export type FileReadOp = (typeof FileReadOp)[keyof typeof FileReadOp];
/** The `op` of `file_write`: a whole file, or a replacement of text in one. */
export const FileWriteOp = { Write: "write", Edit: "edit" } as const;
export type FileWriteOp = (typeof FileWriteOp)[keyof typeof FileWriteOp];

/** The built-in tools that read or change files in the working folder (selectable by name; not served by default). */
export const FILE_TOOLS: readonly BuiltinTool[] = [
  BuiltinTool.FileRead,
  BuiltinTool.FileWrite,
  BuiltinTool.MoveFile,
  BuiltinTool.Grep,
  BuiltinTool.Glob,
];

/** The built-in tools that start and watch long-lived processes and read logs (selectable by name; not served by default). */
export const PROCESS_TOOLS: readonly BuiltinTool[] = [
  BuiltinTool.ProcessStart,
  BuiltinTool.ProcessStop,
  BuiltinTool.ProcessList,
  BuiltinTool.ProcessStatus,
  BuiltinTool.LogRead,
];

/** The built-in tools that start a candidate (a copy of the program built from a task checkout), look at it, call it and stop it (selectable by name; not served by default). */
export const CANDIDATE_TOOLS: readonly BuiltinTool[] = [
  BuiltinTool.CandidateStart,
  BuiltinTool.CandidateStop,
  BuiltinTool.CandidateStatus,
  BuiltinTool.CandidateLogs,
  BuiltinTool.CandidateCall,
  BuiltinTool.CandidateView,
];

/** The built-in tools that open a terminal, type into it, read it and wait for it (served only when the host runs terminals; selectable by name; not served by default; not working-folder tools). */
export const TERMINAL_TOOLS: readonly BuiltinTool[] = [
  BuiltinTool.TerminalOpen,
  BuiltinTool.TerminalList,
  BuiltinTool.TerminalRead,
  BuiltinTool.TerminalSend,
  BuiltinTool.TerminalWait,
  BuiltinTool.TerminalRun,
];

/** The built-in tools that work in the session's working folder: the ones the model is told its folder for (the file tools and the shell). */
export const FOLDER_TOOLS: readonly BuiltinTool[] = [...FILE_TOOLS, BuiltinTool.Bash, ...PROCESS_TOOLS, ...CANDIDATE_TOOLS];

/** What the built-in runtime serves by default: one tool, the shell. */
export const DEFAULT_BUILTIN_TOOLS: readonly BuiltinTool[] = [BuiltinTool.Bash];
