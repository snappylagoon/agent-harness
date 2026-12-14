import { AiErrorCode, PANE_PLACEMENTS, TERMINAL_READ_LINES, TERMINAL_WAIT_MAX_MS, TERMINAL_WAIT_UNTILS, TerminalWaitUntil } from "@agent-harness/core";
import type { AgentTerminalPort, AgentTerminalView } from "@agent-harness/core";
import { z } from "zod";

import { AiToolAccess, AiToolErrorKind } from "./Contract";
import { BuiltinTool } from "./BuiltinNames";
import { AiToolFailure } from "./Local";
import type { AiToolContext, AiToolOptions, LocalRuntime } from "./Local";
import { classifyCommand } from "./ShellRisk";

/**
 * The agent's terminals: `terminal_open`, `terminal_list`, `terminal_read`, `terminal_send`, `terminal_wait`, `terminal_run` (docs/AGENTS.md, "Terminals").
 *
 *     terminal_open(cwd?, shell?, title?, placement?)             -> {id, title, cwd, status, shell, placement?}   (the chat's card links to the pane, placed as asked)
 *     terminal_list()                                             -> the terminals the chat may see
 *     terminal_read(id, mode?, after_line?, max_lines?)           -> {lines, next_line, truncated, status, exit_code} or {rows, cursor, alternate_screen}
 *     terminal_send(id, text?, enter?, interrupt?)                -> {bytes}
 *     terminal_wait(id, until, text?, idle_ms?, timeout_seconds?) -> {reason, status, exit_code, waited_ms}
 *     terminal_run(id, command, timeout_seconds?)                 -> {reason, exit_code, output, truncated, marks, status, waited_ms}
 *
 * The tools are served only when the host gives a port (`AgentTerminalPort`: terminals on). The port is bound to the session: the chat sees
 * its own agent terminals and the shared terminals of the user, and writes to the same. The typed `text` of `terminal_send` is a command
 * line for the command rules (`deny_commands`, the `read_only` shell profile, the risk class and the hooks: `HIGH_RISK_TOOLS.shell`,
 * `Permissions.ts`; `terminal_run` is checked the same way on its `command`), and `terminalSendUnasked` lets a read-only line through without asking, as `bashUnasked` does for `bash`.
 */

const MAX_READ_LINES = 1000;
const MAX_WAIT_SECONDS = TERMINAL_WAIT_MAX_MS / 1000;
const DEFAULT_WAIT_SECONDS = 30;
/** The tool's own timeout leaves room beyond the longest wait. */
const WAIT_SLACK_SECONDS = 15;

export const TerminalReadMode = { Stream: "stream", Screen: "screen" } as const;
export type TerminalReadMode = (typeof TerminalReadMode)[keyof typeof TerminalReadMode];

const json = (value: unknown): string => JSON.stringify(value, null, 2);

/** Whether a `terminal_send` call needs no asking: it types nothing (an interrupt, or only Enter), or every line it types is a read-only command. */
/** Whether a `terminal_run` call needs no asking: its one command line is read-only (the same rule as `terminalSendUnasked`, on the `command`). */
export function terminalRunUnasked(input: Readonly<Record<string, unknown>>): boolean {
  const command = typeof input["command"] === "string" ? input["command"] : "";
  return command.trim() !== "" && classifyCommand(command).risk === "safe";
}

export function terminalSendUnasked(input: Readonly<Record<string, unknown>>): boolean {
  const text = typeof input["text"] === "string" ? input["text"] : "";
  return text.trim() === "" || classifyCommand(text).risk === "safe";
}

/** A refusal of the port, as the tool's failure: its code is the protocol's, the kind says who is at fault. */
function failure(error: unknown): AiToolFailure {
  if (error instanceof AiToolFailure) {
    return error;
  }
  const code = typeof error === "object" && error !== null && "code" in error ? (error as { code: unknown }).code : null;
  const message = error instanceof Error ? error.message : String(error);
  if (code === AiErrorCode.TerminalNotFound) {
    return new AiToolFailure(AiToolErrorKind.Input, AiErrorCode.TerminalNotFound, message);
  }
  if (code === AiErrorCode.TerminalNotShared) {
    return new AiToolFailure(AiToolErrorKind.Denied, AiErrorCode.TerminalNotShared, message);
  }
  if (typeof code === "string" && Object.values(AiErrorCode).includes(code as AiErrorCode)) {
    return new AiToolFailure(AiToolErrorKind.Target, code, message);
  }
  return new AiToolFailure(AiToolErrorKind.Target, AiErrorCode.TerminalsNotConfigured, message);
}

const described = (view: AgentTerminalView) => ({
  id: view.id,
  title: view.title,
  cwd: view.cwd,
  shell: view.shell,
  status: view.status,
  exit_code: view.exitCode,
  opener: view.opener,
  shared: view.shared,
});

/** Register the six terminal tools on `runtime`; `port` is the chat's port, or null when terminals are off (then a call is refused as not configured). */
export function registerTerminalTools(runtime: LocalRuntime, port: (context: AiToolContext) => AgentTerminalPort | null, serving: ReadonlySet<string>): void {
  const serve = <S extends z.ZodObject>(declaration: AiToolOptions<S>): void => {
    if (serving.has(declaration.name)) {
      runtime.tool(declaration);
    }
  };
  const portOf = (context: AiToolContext): AgentTerminalPort => {
    const bound = port(context);
    if (bound === null) {
      throw new AiToolFailure(AiToolErrorKind.Denied, AiErrorCode.TerminalsNotConfigured, "terminals are not available here");
    }
    return bound;
  };
  const guarded = async <T>(work: () => T | Promise<T>): Promise<T> => {
    try {
      return await work();
    } catch (error) {
      throw failure(error);
    }
  };

  serve({
    name: BuiltinTool.TerminalOpen,
    description:
      "Open an interactive terminal (a shell on a pty) that the person sees in their workspace and you can drive with `terminal_send`, `terminal_read` and `terminal_wait`. " +
      "Use it for what needs a live shell: a REPL, a dev server you watch, an interactive program. For a one-off command use `bash`. `cwd` defaults to your working folder; " +
      "Leave `shell` out unless the person asked for one: the default shell fits, and a name the host does not have is refused with the list of the ones it has; `title` labels the tab; `placement` says where the person's Show terminal link puts the pane (`beside` the focused one, `below` it, as a `tab` of its group, or in a `new_group`; left out: beside). Answers `{id, title, cwd, status, shell}`. A person approves each call.",
    input: z.object({ cwd: z.string().optional(), shell: z.string().optional(), title: z.string().max(120).optional(), placement: z.enum(PANE_PLACEMENTS).optional() }),
    access: AiToolAccess.Delete,
    run: async ({ cwd, shell, title, placement }, context) => {
      const view = await guarded(() => portOf(context).open({ ...(cwd === undefined ? {} : { cwd }), ...(shell === undefined ? {} : { shell }), ...(title === undefined ? {} : { title }) }));
      return json({ id: view.id, title: view.title, cwd: view.cwd, status: view.status, shell: view.shell, ...(placement === undefined ? {} : { placement }) });
    },
  });

  serve({
    name: BuiltinTool.TerminalList,
    description: "The terminals you may use: the ones you opened in this session and the person's terminals they shared with you. Each has its id, title, cwd, shell, status, exit code, who opened it and whether it is shared.",
    access: AiToolAccess.Read,
    run: (_input, context) => json(portOf(context).list().map(described)),
  });

  serve({
    name: BuiltinTool.TerminalRead,
    description:
      "Read a terminal. `mode: \"stream\"` (default) returns the output lines (ANSI codes removed) after line `after_line` (default 0): pass the answer's `next_line` back as `after_line` " +
      "to get only what is new; `truncated` is true when older lines were dropped. `max_lines` defaults to " + `${TERMINAL_READ_LINES}` + ` (at most ${MAX_READ_LINES}). ` +
      "`mode: \"screen\"` returns what the screen shows now (`rows`, `cursor`, `alternate_screen`): use it for a full-screen program (an editor, a pager, `top`).",
    input: z.object({
      id: z.string().min(1),
      mode: z.enum([TerminalReadMode.Stream, TerminalReadMode.Screen]).default(TerminalReadMode.Stream),
      after_line: z.number().int().min(0).optional(),
      max_lines: z.number().int().min(1).max(MAX_READ_LINES).default(TERMINAL_READ_LINES),
    }),
    access: AiToolAccess.Read,
    run: async ({ id, mode, after_line: afterLine, max_lines: maxLines }, context) => {
      const bound = portOf(context);
      if (mode === TerminalReadMode.Screen) {
        const screen = await guarded(() => bound.readScreen(id));
        return json({ rows: screen.rows, cursor: screen.cursor, alternate_screen: screen.alternate, status: screen.status, exit_code: screen.exitCode });
      }
      const read = await guarded(() => bound.readLines(id, { ...(afterLine === undefined ? {} : { afterLine }), maxLines }));
      return json({ lines: read.lines, next_line: read.nextLine, truncated: read.truncated, status: read.status, exit_code: read.exitCode });
    },
  });

  serve({
    name: BuiltinTool.TerminalSend,
    description:
      "Type into a terminal. `text` is typed as is (no newline is added); `enter: true` presses Enter after it, which runs a command line; `interrupt: true` sends Ctrl-C first. " +
      "The typed text is checked like a `bash` command (the command rules apply to every line). Answers `{bytes}`; read the effect with `terminal_wait` and `terminal_read`. " +
      "A read-only command runs at once; anything else asks the person first. You may write only to terminals you opened or that the person shared.",
    input: z.object({ id: z.string().min(1), text: z.string().optional(), enter: z.boolean().default(false), interrupt: z.boolean().default(false) }),
    access: AiToolAccess.Delete,
    run: async ({ id, text, enter, interrupt }, context) => {
      const sent = await guarded(() => portOf(context).send(id, { ...(text === undefined ? {} : { text }), enter, interrupt }));
      return json({ bytes: sent.bytes });
    },
  });

  serve({
    name: BuiltinTool.TerminalWait,
    description:
      "Wait for a terminal, at most `timeout_seconds` (default " + `${DEFAULT_WAIT_SECONDS}, at most ${MAX_WAIT_SECONDS}` + "). `until: \"idle\"` ends when no output came for `idle_ms`; `until: \"text\"` ends when `text` shows up in the output since the last thing typed; " +
      "`until: \"exit\"` ends when the shell exits. Answers `{reason, status, exit_code, waited_ms}`; `reason` is the one asked for or `timeout`.",
    input: z.object({
      id: z.string().min(1),
      until: z.enum(TERMINAL_WAIT_UNTILS),
      text: z.string().min(1).optional(),
      idle_ms: z.number().int().min(50).max(60_000).optional(),
      timeout_seconds: z.number().int().min(1).max(MAX_WAIT_SECONDS).default(DEFAULT_WAIT_SECONDS),
    }),
    access: AiToolAccess.Read,
    timeoutSeconds: MAX_WAIT_SECONDS + WAIT_SLACK_SECONDS,
    run: async ({ id, until, text, idle_ms: idleMs, timeout_seconds: timeoutSeconds }, context) => {
      if (until === TerminalWaitUntil.Text && text === undefined) {
        throw new AiToolFailure(AiToolErrorKind.Input, "text_required", "`until: text` needs the `text` to wait for");
      }
      const waited = await guarded(() =>
        portOf(context).wait(id, { until, timeoutMs: timeoutSeconds * 1000, signal: context.signal, ...(text === undefined ? {} : { text }), ...(idleMs === undefined ? {} : { idleMs }) }),
      );
      return json({ reason: waited.reason, status: waited.status, exit_code: waited.exitCode, waited_ms: waited.waitedMs });
    },
  });

  serve({
    name: BuiltinTool.TerminalRun,
    description:
      "Run one command line in a terminal and wait for it to finish, at most `timeout_seconds` (default " + `${DEFAULT_WAIT_SECONDS}, at most ${MAX_WAIT_SECONDS}` + "). `command` is one line (no newline); it is checked like a `bash` command. " +
      "Answers `{reason, exit_code, output, truncated, marks, status, waited_ms}`: `output` is what the command printed (ANSI codes removed, the last part when long; `truncated` says it was cut). " +
      "`marks: true` means the shell reported the command's start and end, so `exit_code` is exact and `reason` is `finished`; `marks: false` means this shell does not report them: the call waited for quiet output (`reason: idle`) and `exit_code` is null. " +
      "On `reason: timeout` the command may still run: use `terminal_wait` and `terminal_read`. You may write only to terminals you opened or that the person shared.",
    input: z.object({
      id: z.string().min(1),
      command: z.string().min(1).refine((value) => !/[\r\n]/.test(value), "one line only: no newline in `command`"),
      timeout_seconds: z.number().int().min(1).max(MAX_WAIT_SECONDS).default(DEFAULT_WAIT_SECONDS),
    }),
    access: AiToolAccess.Delete,
    timeoutSeconds: MAX_WAIT_SECONDS + WAIT_SLACK_SECONDS,
    run: async ({ id, command, timeout_seconds: timeoutSeconds }, context) => {
      const ran = await guarded(() => portOf(context).run(id, { command, timeoutMs: timeoutSeconds * 1000, signal: context.signal }));
      return json({ reason: ran.reason, exit_code: ran.exitCode, output: ran.output, truncated: ran.truncated, marks: ran.marks, status: ran.status, waited_ms: ran.waitedMs });
    },
  });
}
