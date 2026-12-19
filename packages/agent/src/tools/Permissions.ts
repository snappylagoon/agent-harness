import { z } from "zod";

import { assertNever, repr, type AiCaller } from "@agent-harness/core";
import { sparseObject } from "@agent-harness/core/Base";
import { autoApproved } from "./Approval";
import { aiToolSpecNeedsApproval, type AiToolAccess, type AiToolSpec } from "./Contract";
import { fnmatchCase } from "./Fnmatch";

/**
 * Permissions: whether a tool call runs, is asked about, or is refused, as Claude Code decides its own tool calls.
 *
 * A **mode** decides a call that no rule decides:
 *
 * | Mode | A call no rule decides |
 * |---|---|
 * | `manual` (unset) | a `read` runs; anything else is asked |
 * | `auto` | a `read` runs; anything else is put to the permission check (one small model call: `allow`, or `ask`) |
 * | `bypass_permissions` | runs |
 *
 * **Rules** name tools by fnmatch pattern (`github___list_*`) and decide first: **deny** (never runs: the model is told,
 * and the tool is not offered) beats **ask** (asked in every mode a person can answer) beats **allow** (runs unasked).
 * An **autonomous** run has nobody to answer: nothing in it is asked, ask rules included; deny rules still hold.
 *
 * **Command rules** (`denyCommands`) name shell commands a turn must never run, by fnmatch pattern over the command's
 * text (`git push*`, `curl * | sh`): checked on every call of a shell before it runs, whatever the mode, autonomous
 * included (`Commands.ts`).
 *
 * A request narrows what the agent allows, never widens it (`aiPermissionSettingsNarrowed`): a stricter mode, more deny
 * and ask rules, fewer allow rules; only the agent makes a run autonomous. What a person answers (once, for the turn,
 * for the session), how long they are waited for and what a no does to the turn are the approval settings'.
 */
const PATTERN = /^[A-Za-z0-9_*?.\-[\]]+$/;

export const AiPermissionMode = {
  Manual: "manual",
  Auto: "auto",
  Bypass: "bypass_permissions",
  /** Nobody can answer: nothing is asked, ask rules are ignored (deny rules still hold). Only an agent's settings set it. */
  Autonomous: "autonomous",
} as const;
export type AiPermissionMode = (typeof AiPermissionMode)[keyof typeof AiPermissionMode];
export const AiPermissionModeSchema = z.enum([AiPermissionMode.Manual, AiPermissionMode.Auto, AiPermissionMode.Bypass, AiPermissionMode.Autonomous]);

/** How strict a mode is: autonomous 0, bypass 1, auto 2, manual 3. */
export function aiPermissionModeStrictness(mode: AiPermissionMode): number {
  return { autonomous: 0, bypass_permissions: 1, auto: 2, manual: 3 }[mode];
}

/** The shell profile: `read_only` lets a shell call run only read commands (`Approval.ts`), whatever the mode. Unset: `default`. */
export const AiShellProfile = { Default: "default", ReadOnly: "read_only" } as const;
export type AiShellProfile = (typeof AiShellProfile)[keyof typeof AiShellProfile];
export const AiShellProfileSchema = z.enum([AiShellProfile.Default, AiShellProfile.ReadOnly]);

export const AiPermissionSettingsSchema = sparseObject({
  /** Unset: manual. */
  mode: AiPermissionModeSchema.optional(),
  allow: z.array(z.string()).readonly().optional(),
  ask: z.array(z.string()).readonly().optional(),
  deny: z.array(z.string()).readonly().optional(),
  /**
   * The older spelling of `mode: "autonomous"`, still accepted (stored settings carry it): `aiPermissionSettingsEffectiveMode`
   * reads both, and everything else reads that.
   */
  autonomous: z.boolean().optional(),
  /** Shell commands never run (`Commands.ts`), any mode. */
  denyCommands: z.array(z.string()).readonly().optional(),
  /** `read_only`: a shell call runs only when every command in it only reads (see `AiShellProfile`). */
  shellProfile: AiShellProfileSchema.optional(),
})
  .superRefine((settings, ctx) => {
    for (const rule of settings.denyCommands ?? []) {
      if (!rule.trim() || rule.length > 500 || /[\n\r\0]/.test(rule)) {
        ctx.addIssue({
          code: "custom",
          message: `${repr(rule)} is not a command rule (one line, up to 500 characters)`,
        });
      }
    }
    for (const field of ["allow", "ask", "deny"] as const) {
      for (const pattern of settings[field] ?? []) {
        if (!PATTERN.test(pattern)) {
          ctx.addIssue({ code: "custom", message: `${repr(pattern)} is not a tool name or pattern` });
        }
      }
    }
  })
  .readonly();
export type AiPermissionSettings = z.infer<typeof AiPermissionSettingsSchema>;

/** The mode in force: autonomous when the flag or the mode says so, else the one set, else manual. */
export function aiPermissionSettingsEffectiveMode(settings: AiPermissionSettings): AiPermissionMode {
  if (settings.autonomous === true) {
    return AiPermissionMode.Autonomous;
  }
  return settings.mode ?? AiPermissionMode.Manual;
}

/** Whether nobody is asked of anything in this run. */
export function aiPermissionSettingsAutonomous(settings: AiPermissionSettings | null | undefined): boolean {
  return settings !== null && settings !== undefined && aiPermissionSettingsEffectiveMode(settings) === AiPermissionMode.Autonomous;
}

function union(a: readonly string[] | undefined, b: readonly string[] | undefined): string[] {
  return [...new Set([...(a ?? []), ...(b ?? [])])];
}

/** A child inherits the effective grant, capped by any explicit restrictions of its own. */
export function aiPermissionSettingsInherited(parent: AiPermissionSettings, child: AiPermissionSettings = {}): AiPermissionSettings {
  const parentMode = aiPermissionSettingsEffectiveMode(parent);
  const childMode = child.mode === undefined && child.autonomous !== true ? parentMode : aiPermissionSettingsEffectiveMode(child);
  const mode = aiPermissionModeStrictness(childMode) > aiPermissionModeStrictness(parentMode) ? childMode : parentMode;
  const parentAllowsAll = parentMode === AiPermissionMode.Bypass || parentMode === AiPermissionMode.Autonomous;
  return AiPermissionSettingsSchema.parse({
    mode,
    allow: child.allow === undefined ? parent.allow : parentAllowsAll ? child.allow : child.allow.filter((rule) => (parent.allow ?? []).includes(rule)),
    ask: union(parent.ask, child.ask),
    deny: union(parent.deny, child.deny),
    denyCommands: union(parent.denyCommands, child.denyCommands),
    ...(parent.shellProfile === AiShellProfile.ReadOnly || child.shellProfile === AiShellProfile.ReadOnly ? { shellProfile: AiShellProfile.ReadOnly } : {}),
  });
}

/**
 * These permissions as a request may narrow them, or why it may not (a string): it may pick a stricter mode and add
 * deny and ask rules; an allow rule it gives must be one of the agent's; it never makes a run autonomous.
 */
export function aiPermissionSettingsNarrowed(
  settings: AiPermissionSettings,
  request: AiPermissionSettings | null | undefined,
): AiPermissionSettings | string {
  if (request === null || request === undefined || Object.keys(request).length === 0) {
    return settings;
  }
  let mode = aiPermissionSettingsEffectiveMode(settings);
  if (aiPermissionSettingsAutonomous(request) && mode !== AiPermissionMode.Autonomous) {
    return "a request may not make a run autonomous";
  }
  if (request.mode !== undefined) {
    if (aiPermissionModeStrictness(request.mode) < aiPermissionModeStrictness(mode)) {
      return `this session's mode is ${mode}; a request may make it stricter, not ${request.mode}`;
    }
    mode = request.mode;
  }
  let allow: readonly string[] = settings.allow ?? [];
  if (request.allow !== undefined) {
    const wider = request.allow.filter((pattern) => !allow.includes(pattern));
    if (wider.length > 0) {
      return `a request may not allow what the session does not: ${wider.join(", ")}`;
    }
    allow = request.allow;
  }
  return AiPermissionSettingsSchema.parse({
    mode,
    allow,
    ask: union(settings.ask, request.ask),
    deny: union(settings.deny, request.deny),
    denyCommands: union(settings.denyCommands, request.denyCommands),
    // a request may set read_only, never clear it
    ...(settings.shellProfile === AiShellProfile.ReadOnly || request.shellProfile === AiShellProfile.ReadOnly
      ? { shellProfile: AiShellProfile.ReadOnly }
      : {}),
  });
}

/** `check`: the permission check decides (`auto`). */
export type Verdict = "allow" | "ask" | "check" | "deny";

/**
 * What the permissions say about a call before anyone is asked. `silent`: a `read` that runs as it always has, with
 * nothing to record.
 */
export type AiPermissionVerdict = {
  readonly verdict: Verdict;
  readonly by: string;
  readonly reason: string;
  readonly silent: boolean;
};

function verdict(verdictOf: Verdict, by: string, reason: string = "", silent: boolean = false): AiPermissionVerdict {
  return { verdict: verdictOf, by, reason, silent };
}

function matching(name: string, patterns: readonly string[] | undefined): string | null {
  return (patterns ?? []).find((pattern) => fnmatchCase(name, pattern)) ?? null;
}

export function verdictFor(
  spec: AiToolSpec,
  permissions: AiPermissionSettings | null | undefined,
  options: { autoApprove?: AiToolAccess | null; caller?: AiCaller | null } = {},
): AiPermissionVerdict {
  const settings = permissions ?? AiPermissionSettingsSchema.parse({});
  const name = spec.tool.name;
  const needsApproval = aiToolSpecNeedsApproval(spec);
  let rule = matching(name, settings.deny);
  if (rule !== null) {
    return verdict("deny", `rule:${rule}`, `${name} is denied by the rule ${repr(rule)}`);
  }
  const mode = aiPermissionSettingsEffectiveMode(settings);
  if (mode === AiPermissionMode.Autonomous) {
    return verdict("allow", "mode:autonomous", "an autonomous run never asks", !needsApproval);
  }
  rule = matching(name, settings.ask);
  if (rule !== null) {
    return verdict("ask", `rule:${rule}`, `${name} is always asked about (rule ${repr(rule)})`);
  }
  rule = matching(name, settings.allow);
  if (rule !== null) {
    return verdict("allow", `rule:${rule}`, `${name} is allowed by the rule ${repr(rule)}`, !needsApproval);
  }
  if (!needsApproval) {
    return verdict("allow", "access:read", "", true);
  }
  const autoApprove = options.autoApprove ?? null;
  const caller = options.caller ?? null;
  if (autoApproved(spec, autoApprove, caller)) {
    const level = autoApprove !== null ? autoApprove : "none";
    const who = caller !== null ? caller.id : "nobody";
    return verdict("allow", "policy:auto_approve", `${spec.access} is allowed up to ${level} for ${who}`);
  }
  switch (mode) {
    case AiPermissionMode.Bypass:
      return verdict("allow", "mode:bypass_permissions", "permissions are bypassed for this run");
    case AiPermissionMode.Auto:
      return verdict("check", "mode:auto");
    case AiPermissionMode.Manual:
      return verdict("ask", "mode:manual");
    default:
      // `autonomous` was answered above, before the ask rules
      return assertNever(mode, "permission mode");
  }
}

/**
 * The calls only the permission check's LLM leg may judge (`isHighRisk`). A decision model (`decision`) is never consulted for them:
 * it is a small, fast model, and these are the calls where a wrong yes costs most. The check's chain is cut to its chat entries; with
 * no chat entry left, a person is asked. Everything here is a name or a pattern; nothing decides anything but who may be consulted.
 */
export const HIGH_RISK_TOOLS = Object.freeze({
  /** Tools that run a command line (fnmatch over the tool's name, an MCP server's prefix included). */
  shell: ["bash", "shell", "sh", "exec", "exec_*", "execute*", "run_command", "run_shell*", "run_script", "terminal", "terminal_send", "terminal_run", "*___bash", "*___shell", "*___exec*"],
  /** Programs that reach the network. */
  network: ["curl", "wget", "nc", "ncat", "ssh", "scp", "sftp", "ftp", "rsync", "telnet", "git push", "git clone", "git fetch", "git pull", "npm publish"],
  /** Programs and flags that remove, overwrite or reconfigure. */
  destructive: ["rm", "rmdir", "dd", "mkfs", "shred", "chmod", "chown", "sudo", "kill", "killall", "pkill", "truncate", "mv", "git reset", "git clean", "git rebase", "git checkout --", "drop table", "drop database"],
  /** Names of the files and folders that hold secrets. */
  secrets: [".env", ".ssh", ".aws", ".gnupg", ".kube", ".docker", ".netrc", ".npmrc", ".pgpass", ".git-credentials", "id_rsa", "id_ed25519", "credentials", "secrets.json", "secrets.yaml", ".pem", ".p12", ".pfx"],
} as const);

/** The keys of a call's input that carry a command line, and those that carry a path (matched case-insensitively). */
const COMMAND_KEYS: ReadonlySet<string> = new Set([
  "command",
  "cmd",
  "script",
  "shell_command",
  "command_line",
  "commandline",
  "args",
  "argv",
  "text",
]);
const PATH_KEYS: ReadonlySet<string> = new Set([
  "path",
  "file_path",
  "filepath",
  "file",
  "files",
  "paths",
  "dir",
  "directory",
  "directory_path",
  "directorypath",
  "cwd",
  "destination",
  "dest",
  "source",
  "src",
  "target",
  "target_file",
  "targetfile",
  "target_dir",
  "targetdir",
  "absolute_path",
  "absolutepath",
  "search_path",
  "searchpath",
  "from",
  "to",
  "old_path",
  "new_path",
]);

function texts(value: unknown, into: string[] = []): string[] {
  if (typeof value === "string") {
    into.push(value);
  } else if (Array.isArray(value)) {
    for (const item of value) {
      texts(item, into);
    }
  } else if (typeof value === "object" && value !== null) {
    for (const item of Object.values(value)) {
      texts(item, into);
    }
  }
  return into;
}

const ESCAPE = /[.*+?^${}()|[\]\\]/g;

function mentions(text: string, words: readonly string[]): string | null {
  const lower = text.toLowerCase();
  return words.find((word) => new RegExp(`(^|[^a-z0-9_])${word.replace(ESCAPE, "\\$&")}($|[^a-z0-9_])`).test(lower)) ?? null;
}

/** The command lines of a call to a shell-style tool (`HIGH_RISK_TOOLS.shell`): what its `command`-like inputs hold; none for any other tool. */
export function shellCommandsOf(spec: AiToolSpec, input: unknown): string[] {
  if (!HIGH_RISK_TOOLS.shell.some((pattern) => fnmatchCase(spec.tool.name, pattern))) {
    return [];
  }
  return commandLinesOf(input);
}

/** The command lines in a call's input (its `command`-like fields), whatever the tool is. */
export function commandLinesOf(input: unknown): string[] {
  const record = typeof input === "object" && input !== null && !Array.isArray(input) ? (input as Record<string, unknown>) : {};
  return Object.entries(record).filter(([key]) => COMMAND_KEYS.has(key.toLowerCase())).flatMap(([, value]) => texts(value));
}

/** A path that leaves the working folder: absolute, a drive, a UNC path, `~` or with a `..` segment. */
const OUTSIDE = /^(?:[A-Za-z]:[\\/]|[\\/]|~)|(?:^|[\\/])\.\.(?:[\\/]|$)/;

/**
 * Why a call is high-risk, or null when it is not: a shell-style tool running a network or destructive command (or one whose command
 * cannot be read), a write or delete of a path outside the working folder (absolute, `~` or with `..`), or any call that touches a file
 * that holds secrets. Conservative on purpose: a false positive only costs the decision model's help.
 */
export function highRiskReason(spec: AiToolSpec, input: unknown): string | null {
  const name = spec.tool.name;
  const record = typeof input === "object" && input !== null && !Array.isArray(input) ? (input as Record<string, unknown>) : {};
  if (HIGH_RISK_TOOLS.shell.some((pattern) => fnmatchCase(name, pattern))) {
    const commands = commandLinesOf(record);
    if (commands.length === 0) {
      return `${name} runs a command that cannot be read`;
    }
    for (const command of commands) {
      const hit = mentions(command, HIGH_RISK_TOOLS.network) ?? mentions(command, HIGH_RISK_TOOLS.destructive);
      if (hit !== null) {
        return `${name} runs a command with ${hit}`;
      }
    }
  }
  const paths = Object.entries(record).filter(([key]) => PATH_KEYS.has(key.toLowerCase())).flatMap(([, value]) => texts(value));
  if (spec.access !== "read" && paths.some((path) => OUTSIDE.test(path))) {
    return `${name} writes outside the working folder`;
  }
  const everything = texts(input);
  for (const text of everything) {
    const lower = text.toLowerCase();
    const secret = HIGH_RISK_TOOLS.secrets.find((word) => (word.startsWith(".") ? lower.includes(word) : mentions(lower, [word]) !== null));
    if (secret !== undefined) {
      return `${name} touches ${secret}`;
    }
  }
  return null;
}

/** Whether a call is high-risk (`HIGH_RISK_TOOLS`): only the check's LLM leg may judge it. */
export function isHighRisk(spec: AiToolSpec, input: unknown): boolean {
  return highRiskReason(spec, input) !== null;
}
