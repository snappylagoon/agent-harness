import { AgentScope, agentToYaml, checkAgent } from "@agent-harness/core";
import type { AgentFileError } from "@agent-harness/core";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { AGENT_FILE_SUFFIX } from "./Resolve";

/** Why a definition was not written: `invalid` (what is wrong, by key) or `exists` (another file already holds the slug). */
export const AgentWriteFailure = { Invalid: "invalid", Exists: "exists" } as const;
export type AgentWriteFailure = (typeof AgentWriteFailure)[keyof typeof AgentWriteFailure];

export class AgentWriteError extends Error {
  constructor(
    readonly failure: AgentWriteFailure,
    message: string,
    readonly errors: readonly AgentFileError[] = [],
  ) {
    super(message);
    this.name = "AgentWriteError";
  }
}

export interface IAgentWriteOptions {
  /** The scope the file is for (its refusals apply): `user` (default) or `project`. */
  readonly scope?: AgentScope;
  /** The file being updated (an agent of this folder that a person is editing). Without it, a slug that is taken is refused. */
  readonly replacing?: string;
}

export interface IAgentWritten {
  readonly path: string;
  readonly revision: string;
  /** A new file (false: an existing one was updated). */
  readonly created: boolean;
}

/** What this process wrote through `writeAgent` lately, by path: the host records those itself (with the caller), so the file reload does not record them again. */
// Held on `globalThis`: the kernel may load the directory plugin as another instance of this module than the host's, and both must see the same writes.
const OWN_WRITES_KEY = Symbol.for("agent-harness.plugin-agents.own-writes");
const OWN_WRITES: Map<string, { readonly text: string; readonly at: number }> = ((globalThis as Record<symbol, unknown>)[OWN_WRITES_KEY] ??= new Map()) as Map<string, { readonly text: string; readonly at: number }>;
const OWN_WRITE_MS = 10_000;

/** Whether `text` is what `writeAgent` wrote to `path` in the last few seconds (the host's own save, restore or import, not a hand edit); a match is used up. */
export function takeOwnWrite(path: string, text: string, now: number = Date.now()): boolean {
  const key = resolve(path);
  const own = OWN_WRITES.get(key);
  if (own === undefined || own.text !== text || now - own.at >= OWN_WRITE_MS) {
    return false;
  }
  OWN_WRITES.delete(key);
  return true;
}

/** The slug a file declares, or null when it is not an agent file that reads. */
function slugOf(path: string): string | null {
  try {
    const raw: unknown = Bun.YAML.parse(readFileSync(path, "utf8"));
    const slug = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>)["agent"] : undefined;
    return typeof slug === "string" ? slug : null;
  } catch {
    return null;
  }
}

/**
 * Write a definition into `directory` as `<slug>.agent.yaml` (what `agents.save` does): the file is checked first (the same rules as the loader, so a
 * file written here is one the loader accepts), and a slug that another file of the folder already holds is refused unless that file is `replacing`.
 * The write is atomic (a temporary file, then a rename), so a watcher never reads half a file. When `replacing` is a file of another name (the slug
 * was changed), the new file is written and the old one removed.
 */
export function writeAgent(directory: string, definition: unknown, options: IAgentWriteOptions = {}): IAgentWritten {
  const checked = checkAgent(definition, options.scope ?? AgentScope.User);
  if (!checked.ok) {
    throw new AgentWriteError(AgentWriteFailure.Invalid, `the agent is not valid: ${checked.errors.map((error) => (error.path === "" ? error.message : `${error.path}: ${error.message}`)).join("; ")}`, checked.errors);
  }
  const slug = checked.definition.agent;
  const target = resolve(join(directory, `${slug}${AGENT_FILE_SUFFIX}`));
  const replacing = options.replacing === undefined ? undefined : resolve(options.replacing);
  const holders = existsSync(directory)
    ? readdirSync(directory)
        .filter((name) => name.endsWith(AGENT_FILE_SUFFIX))
        .map((name) => resolve(join(directory, name)))
        .filter((path) => path === target || slugOf(path) === slug)
    : [];
  if (holders.some((path) => path !== replacing)) {
    throw new AgentWriteError(AgentWriteFailure.Exists, `an agent named "${slug}" already exists in ${directory}`);
  }
  mkdirSync(directory, { recursive: true });
  const created = !existsSync(target);
  const temporary = `${target}.${process.pid}.tmp`;
  const text = agentToYaml(checked.definition);
  OWN_WRITES.set(target, { text, at: Date.now() });
  writeFileSync(temporary, text, "utf8");
  renameSync(temporary, target);
  if (replacing !== undefined && replacing !== target) {
    rmSync(replacing, { force: true });
  }
  return { path: target, revision: checked.revision, created };
}
