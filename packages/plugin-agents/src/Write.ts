import { AgentScope, agentToYaml, checkAgent } from "@agent-harness/plugin-sdk";
import type { AgentFileError } from "@agent-harness/plugin-sdk";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { AGENT_FILE_SUFFIX } from "./Resolve";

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
  readonly scope?: AgentScope;
  readonly replacing?: string;
}

export interface IAgentWritten {
  readonly path: string;
  readonly revision: string;
  readonly created: boolean;
}

const OWN_WRITES_KEY = Symbol.for("agent-harness.plugin-agents.own-writes");
const OWN_WRITES: Map<string, { readonly text: string; readonly at: number }> = ((globalThis as Record<symbol, unknown>)[OWN_WRITES_KEY] ??= new Map()) as Map<string, { readonly text: string; readonly at: number }>;
const OWN_WRITE_MS = 10_000;

export function takeOwnWrite(path: string, text: string, now: number = Date.now()): boolean {
  const key = resolve(path);
  const own = OWN_WRITES.get(key);
  if (own === undefined || own.text !== text || now - own.at >= OWN_WRITE_MS) {
    return false;
  }
  OWN_WRITES.delete(key);
  return true;
}

function slugOf(path: string): string | null {
  try {
    const raw: unknown = Bun.YAML.parse(readFileSync(path, "utf8"));
    const slug = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>)["agent"] : undefined;
    return typeof slug === "string" ? slug : null;
  } catch {
    return null;
  }
}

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
