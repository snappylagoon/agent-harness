import { AgentScope } from "./Names";

/** One thing wrong with a file: the path of the key (`tools.enabled[0]`, empty for the whole file) and why. */
export type AgentFileError = { readonly path: string; readonly message: string };

// Keys a shared file never carries: how to start a process, where it runs, a credential, a folder. Matched case-insensitively at any depth
// outside an inline skill (whose files are text, and are checked for secret values only).
const FORBIDDEN_KEYS: ReadonlyMap<string, string> = new Map([
  ["command", "a command"],
  ["args", "command arguments"],
  ["env", "environment variables"],
  ["cwd", "a working directory"],
  ["headers", "headers (an inline server waits for the endpoints seam)"],
  ["url", "a server address (name a server the host already has)"],
  ["apikey", "a secret"],
  ["api_key", "a secret"],
  ["token", "a secret"],
  ["password", "a secret"],
  ["secret", "a secret"],
  ["secrets", "secrets"],
  ["folder", "a folder path"],
  ["folders", "folder paths"],
  ["path", "a folder path"],
  ["paths", "folder paths"],
  ["workspace", "a folder path"],
]);

const SECRET_VALUE = [
  /\bsk-[A-Za-z0-9_-]{16,}/,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\bBearer\s+[A-Za-z0-9._~+/-]{20,}/,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}/,
];
const ABSOLUTE_PATH = /^(\/|~|[A-Za-z]:[\\/]|\\\\)/;

/** The path of a key, as a person reads it: `a.b[0].c`. */
export function agentPath(parts: readonly (string | number | symbol)[]): string {
  return parts.reduce<string>(
    (out, part) => (typeof part === "number" ? `${out}[${part}]` : out === "" ? String(part) : `${out}.${String(part)}`),
    "",
  );
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** The strings of the file that are names, never prose: a path in one of them is a folder. */
function names(raw: Record<string, unknown>): [string, unknown][] {
  const out: [string, unknown][] = [
    ["agent", raw.agent],
    ["model", raw.model],
  ];
  const list = (key: string, value: unknown): void => {
    if (Array.isArray(value)) {
      value.forEach((item, index) => out.push([`${key}[${index}]`, isRecord(item) ? item.name : item]));
    }
  };
  list("mcp", raw.mcp);
  list("skills", raw.skills);
  if (isRecord(raw.tools)) {
    list("tools.enabled", raw.tools.enabled);
  }
  return out;
}

function walk(value: unknown, path: readonly (string | number)[], out: AgentFileError[], skipSkills: boolean): void {
  if (typeof value === "string") {
    if (SECRET_VALUE.some((pattern) => pattern.test(value))) {
      out.push({ path: agentPath(path), message: "looks like a secret value; a file never carries one" });
    }
  } else if (Array.isArray(value)) {
    value.forEach((item, index) => walk(item, [...path, index], out, skipSkills));
  } else if (isRecord(value)) {
    for (const [key, item] of Object.entries(value)) {
      const what = FORBIDDEN_KEYS.get(key.toLowerCase());
      if (what !== undefined) {
        out.push({ path: agentPath([...path, key]), message: `refused: a file never carries ${what}` });
      } else if (!(skipSkills && path.length === 0 && key === "skills")) {
        walk(item, [...path, key], out, skipSkills);
      }
    }
  }
}

/**
 * What a file may not carry, whatever the schema says: a stdio command (`command`, `args`, `env`, `cwd`), a secret value, a folder
 * path, `full` access, and for a third-party origin (a bundle) any `approvals`. Read from the parsed text before the schema, so the
 * message names the forbidden thing and not "unknown key". Empty: nothing refused.
 */
export function agentRefusals(raw: unknown, scope: AgentScope = AgentScope.User): AgentFileError[] {
  const out: AgentFileError[] = [];
  if (!isRecord(raw)) {
    return out;
  }
  walk(raw, [], out, true);
  // an inline skill is text and text files: only checked for secret values
  if (Array.isArray(raw.skills)) {
    raw.skills.forEach((skill, index) => {
      if (isRecord(skill)) {
        walk(skill.body, ["skills", index, "body"], out, false);
        walk(skill.files, ["skills", index, "files"], out, false);
      }
    });
  }
  for (const [path, value] of names(raw)) {
    if (typeof value === "string" && ABSOLUTE_PATH.test(value)) {
      out.push({ path, message: "refused: a file never carries a folder path" });
    }
  }
  const file = raw.instructionsFile;
  if (typeof file === "string" && (ABSOLUTE_PATH.test(file) || file.split(/[\\/]/).includes(".."))) {
    out.push({ path: "instructionsFile", message: "refused: a path inside the bundle, never an absolute one or one that leaves it" });
  }
  const access: [string, unknown][] = [
    ["tools.access", isRecord(raw.tools) ? raw.tools.access : undefined],
    ["approvals.autoApprove", isRecord(raw.approvals) ? raw.approvals.autoApprove : undefined],
  ];
  for (const [path, value] of access) {
    if (typeof value === "string" && value.toLowerCase() === "full") {
      out.push({ path, message: "refused: a file never carries full access" });
    }
  }
  if (scope === AgentScope.Bundle && raw.approvals !== undefined) {
    out.push({ path: "approvals", message: "refused: an agent from a bundle never sets approvals" });
  }
  return out;
}
