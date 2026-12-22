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
/** The skills tool: not a BuiltinTool (it is offered by the skills source), but the name is shared with browser-safe code. */
export const SKILLS_TOOL = "skills";
export type BuiltinTool = (typeof BuiltinTool)[keyof typeof BuiltinTool];

export const FileReadOp = { List: "list", Read: "read", Image: "image" } as const;
export type FileReadOp = (typeof FileReadOp)[keyof typeof FileReadOp];
export const FileWriteOp = { Write: "write", Edit: "edit" } as const;
export type FileWriteOp = (typeof FileWriteOp)[keyof typeof FileWriteOp];

export const FILE_TOOLS: readonly BuiltinTool[] = [
  BuiltinTool.FileRead,
  BuiltinTool.FileWrite,
  BuiltinTool.MoveFile,
  BuiltinTool.Grep,
  BuiltinTool.Glob,
];

export const PROCESS_TOOLS: readonly BuiltinTool[] = [
  BuiltinTool.ProcessStart,
  BuiltinTool.ProcessStop,
  BuiltinTool.ProcessList,
  BuiltinTool.ProcessStatus,
  BuiltinTool.LogRead,
];

export const CANDIDATE_TOOLS: readonly BuiltinTool[] = [
  BuiltinTool.CandidateStart,
  BuiltinTool.CandidateStop,
  BuiltinTool.CandidateStatus,
  BuiltinTool.CandidateLogs,
  BuiltinTool.CandidateCall,
  BuiltinTool.CandidateView,
];

export const TERMINAL_TOOLS: readonly BuiltinTool[] = [
  BuiltinTool.TerminalOpen,
  BuiltinTool.TerminalList,
  BuiltinTool.TerminalRead,
  BuiltinTool.TerminalSend,
  BuiltinTool.TerminalWait,
  BuiltinTool.TerminalRun,
];

export const FOLDER_TOOLS: readonly BuiltinTool[] = [...FILE_TOOLS, BuiltinTool.Bash, ...PROCESS_TOOLS, ...CANDIDATE_TOOLS];

export const DEFAULT_BUILTIN_TOOLS: readonly BuiltinTool[] = [BuiltinTool.Bash];
