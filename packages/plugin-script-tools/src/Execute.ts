import { join } from "node:path";

import Ajv from "ajv";
import type { ValidateFunction } from "ajv";
import { run as runScript } from "@agent-harness/script-runner";
import type { RunRequest, RunResult } from "@agent-harness/script-runner";

import { ToolEventKind, isRunnable, reduceTool } from "./Lifecycle";
import { verifyHash } from "./Manifest";
import type { IToolEntry } from "./Scopes";
import { lifecycleOf, notRunnableReason } from "./State";
import { ToolTrust, TrustVerdict } from "./Trust";


export type RunScript = (request: RunRequest) => Promise<RunResult>;

export interface IExecuteDeps {
  readonly runner?: RunScript;
  readonly dataDir: string;
  readonly trust: ToolTrust;
}

export interface IExecuteWhere {
  readonly projectRoot: string | null;
  readonly cwd: string | null;
  readonly signal?: AbortSignal;
}

export type ExecuteResult = { readonly ok: boolean; readonly text: string };

const ajv = new Ajv({ strict: false, allErrors: true });
const validators = new Map<string, { readonly schema: unknown; readonly validate: ValidateFunction }>();

export function schemaProblem(schema: Readonly<Record<string, unknown>>): string | null {
  try {
    ajv.compile(schema);
    return null;
  } catch (error) {
    return `args_schema is not a usable JSON Schema: ${error instanceof Error ? error.message : String(error)}`;
  }
}

function argsProblem(key: string, schema: Readonly<Record<string, unknown>>, args: unknown): string | null {
  let known = validators.get(key);
  if (known === undefined || known.schema !== schema) {
    try {
      known = { schema, validate: ajv.compile(schema) };
    } catch (error) {
      return `args_schema is not a usable JSON Schema: ${error instanceof Error ? error.message : String(error)}`;
    }
    validators.set(key, known);
  }
  return known.validate(args) ? null : ajv.errorsText(known.validate.errors, { dataVar: "args" });
}

function textOf(result: RunResult): ExecuteResult {
  switch (result.status) {
    case "finished": {
      if (result.envelope === null) {
        return { ok: true, text: result.text };
      }
      const files = result.envelope.files.length === 0 ? "" : `\nfiles: ${result.envelope.files.join(", ")}`;
      return { ok: result.envelope.ok, text: `${result.envelope.text}${files}` };
    }
    case "failed":
      return { ok: false, text: `the script failed (exit ${result.exitCode ?? "none"}): ${result.message}${result.stderrTail === "" ? "" : `\n${result.stderrTail}`}` };
    case "timed_out":
      return { ok: false, text: `the script did not finish in ${Math.round(result.timeoutMs / 1000)} seconds and was stopped` };
    case "aborted":
      return { ok: false, text: "the run was stopped" };
  }
}

export async function executeTool(deps: IExecuteDeps, entry: IToolEntry, args: Readonly<Record<string, unknown>>, where: IExecuteWhere): Promise<ExecuteResult> {
  const state = lifecycleOf(entry);
  if (!isRunnable(state) || entry.tool === null) {
    return { ok: false, text: notRunnableReason(entry.name, state) };
  }
  const { manifest, entryText } = entry.tool;
  if (!verifyHash(manifest, entryText)) {
    reduceTool(state, { kind: ToolEventKind.hashMismatch, version: manifest.version, hash: manifest.sha256, reason: "the hash does not match" });
    return { ok: false, text: `the tool "${entry.name}" changed on disk (hash mismatch) and is not run: write it again with tool_write op update` };
  }
  const wrong = argsProblem(`${entry.scope}:${entry.name}`, manifest.args_schema, args);
  if (wrong !== null) {
    return { ok: false, text: `the arguments do not fit the tool "${entry.name}": ${wrong}` };
  }
  if (deps.trust.trustOf(entry.scope, where.projectRoot, entry.name, manifest.sha256) === TrustVerdict.needsApproval) {
    deps.trust.approve(entry.scope, where.projectRoot, entry.name, manifest.sha256);
  }
  try {
    const result = await (deps.runner ?? runScript)({
      language: manifest.interpreter,
      file: join(entry.folder, manifest.entry),
      cwd: where.cwd ?? entry.folder,
      input: args,
      timeoutMs: manifest.timeout_seconds * 1000,
      env: manifest.env,
      dataDir: deps.dataDir,
      ...(where.signal === undefined ? {} : { signal: where.signal }),
    });
    return textOf(result);
  } catch (error) {
    return { ok: false, text: error instanceof Error ? error.message : String(error) };
  }
}
