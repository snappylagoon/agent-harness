import { z } from "zod";

import { assertNever } from "@agent-harness/protocol/Never";
import { repr, type AiCaller } from "@agent-harness/core/Authoring";
import { sparseObject } from "@agent-harness/core/Authoring";
import { autoApproved } from "./Approval";
import { aiToolSpecNeedsApproval, type AiToolAccess, type AiToolSpec } from "./Contract";
import { fnmatchCase } from "./Fnmatch";

const PATTERN = /^[A-Za-z0-9_*?.\-[\]]+$/;

export const AiPermissionMode = {
  Manual: "manual",
  Auto: "auto",
  Bypass: "bypass_permissions",
  Autonomous: "autonomous",
} as const;
export type AiPermissionMode = (typeof AiPermissionMode)[keyof typeof AiPermissionMode];
export const AiPermissionModeSchema = z.enum([AiPermissionMode.Manual, AiPermissionMode.Auto, AiPermissionMode.Bypass, AiPermissionMode.Autonomous]);

export function aiPermissionModeStrictness(mode: AiPermissionMode): number {
  return { autonomous: 0, bypass_permissions: 1, auto: 2, manual: 3 }[mode];
}

export const AiShellProfile = { Default: "default", ReadOnly: "read_only" } as const;
export type AiShellProfile = (typeof AiShellProfile)[keyof typeof AiShellProfile];
export const AiShellProfileSchema = z.enum([AiShellProfile.Default, AiShellProfile.ReadOnly]);

export const AiPermissionSettingsSchema = sparseObject({
  mode: AiPermissionModeSchema.optional(),
  allow: z.array(z.string()).readonly().optional(),
  ask: z.array(z.string()).readonly().optional(),
  deny: z.array(z.string()).readonly().optional(),
  autonomous: z.boolean().optional(),
  denyCommands: z.array(z.string()).readonly().optional(),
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

export function aiPermissionSettingsEffectiveMode(settings: AiPermissionSettings): AiPermissionMode {
  if (settings.autonomous === true) {
    return AiPermissionMode.Autonomous;
  }
  return settings.mode ?? AiPermissionMode.Manual;
}

export function aiPermissionSettingsAutonomous(settings: AiPermissionSettings | null | undefined): boolean {
  return settings !== null && settings !== undefined && aiPermissionSettingsEffectiveMode(settings) === AiPermissionMode.Autonomous;
}

function union(a: readonly string[] | undefined, b: readonly string[] | undefined): string[] {
  return [...new Set([...(a ?? []), ...(b ?? [])])];
}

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
    ...(settings.shellProfile === AiShellProfile.ReadOnly || request.shellProfile === AiShellProfile.ReadOnly
      ? { shellProfile: AiShellProfile.ReadOnly }
      : {}),
  });
}

export type Verdict = "allow" | "ask" | "check" | "deny";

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
      return assertNever(mode, "permission mode");
  }
}

export const HIGH_RISK_TOOLS = Object.freeze({
  shell: ["bash", "shell", "sh", "exec", "exec_*", "execute*", "run_command", "run_shell*", "run_script", "terminal", "terminal_send", "terminal_run", "*___bash", "*___shell", "*___exec*"],
  network: ["curl", "wget", "nc", "ncat", "ssh", "scp", "sftp", "ftp", "rsync", "telnet", "git push", "git clone", "git fetch", "git pull", "npm publish"],
  destructive: ["rm", "rmdir", "dd", "mkfs", "shred", "chmod", "chown", "sudo", "kill", "killall", "pkill", "truncate", "mv", "git reset", "git clean", "git rebase", "git checkout --", "drop table", "drop database"],
  secrets: [".env", ".ssh", ".aws", ".gnupg", ".kube", ".docker", ".netrc", ".npmrc", ".pgpass", ".git-credentials", "id_rsa", "id_ed25519", "credentials", "secrets.json", "secrets.yaml", ".pem", ".p12", ".pfx"],
} as const);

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

export function shellCommandsOf(spec: AiToolSpec, input: unknown): string[] {
  if (!HIGH_RISK_TOOLS.shell.some((pattern) => fnmatchCase(spec.tool.name, pattern))) {
    return [];
  }
  return commandLinesOf(input);
}

export function commandLinesOf(input: unknown): string[] {
  const record = typeof input === "object" && input !== null && !Array.isArray(input) ? (input as Record<string, unknown>) : {};
  return Object.entries(record).filter(([key]) => COMMAND_KEYS.has(key.toLowerCase())).flatMap(([, value]) => texts(value));
}

const OUTSIDE = /^(?:[A-Za-z]:[\\/]|[\\/]|~)|(?:^|[\\/])\.\.(?:[\\/]|$)/;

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

export function isHighRisk(spec: AiToolSpec, input: unknown): boolean {
  return highRiskReason(spec, input) !== null;
}
