import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

import { SKILL_NAME_RULE, TOOL_LIMITS, entryRefusal, parseManifest, toolHash, verifyHash } from "./Manifest";
import type { ToolManifest, ToolManifestFields } from "./Manifest";
import { ToolScope, toolsDirOf } from "./Scopes";
import type { IToolRoots } from "./Scopes";

/**
 * The one writer of a script tool folder: `<tools dir>/<name>/tool.json` and the entry script. Every write is read back through the loader
 * (`readToolFolder`: the manifest by its schema, the entry present and within the cap, the hash matching). A folder that does not load is removed
 * (when new) or put back as it was, and the reason is thrown as `the tool did not load: <reason>`.
 */

export interface ToolRead {
  readonly manifest: ToolManifest;
  readonly entryText: string;
}

export const MANIFEST_FILE = "tool.json";

/** The history hook: the caller passes the `versions` service call. A failure is a warning, never an error. */
export type RecordToolVersion = (kind: "tool", key: string, snapshot: string, meta: { readonly author: string; readonly source: "tool" }) => void | Promise<unknown>;

export interface IToolWriteOptions {
  /** Names a tool cannot take (built-in tools); a name equal to one or starting with `<one>-` is refused. */
  readonly reservedNames?: readonly string[];
  readonly recordVersion?: RecordToolVersion;
}

export interface IToolInput {
  readonly fields: ToolManifestFields;
  readonly entryText: string;
}

const reason = (error: unknown): string => (error instanceof Error ? error.message : String(error));

function writeFileAtomic(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  const temp = `${path}.${process.pid}.${Date.now()}.tmp`;
  try {
    writeFileSync(temp, text, "utf8");
    renameSync(temp, path);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
}

/** Read a tool folder through the real loader; throws the reason when it does not load. */
export function readToolFolder(folder: string): ToolRead {
  const manifestPath = join(folder, MANIFEST_FILE);
  if (!existsSync(manifestPath)) {
    throw new Error(`${MANIFEST_FILE} is missing`);
  }
  const manifest = parseManifest(readFileSync(manifestPath, "utf8"));
  const entryPath = resolve(folder, manifest.entry);
  const inside = relative(resolve(folder), entryPath);
  if (inside === "" || inside.startsWith("..")) {
    throw new Error(`"${manifest.entry}" is not a path inside the tool's folder`);
  }
  if (!existsSync(entryPath)) {
    throw new Error(`the entry "${manifest.entry}" is missing`);
  }
  const entryText = readFileSync(entryPath, "utf8");
  if (Buffer.byteLength(entryText, "utf8") > TOOL_LIMITS.entryBytes) {
    throw new Error(`the entry is over ${TOOL_LIMITS.entryBytes} bytes`);
  }
  if (!verifyHash(manifest, entryText)) {
    throw new Error("the hash does not match the manifest and the entry");
  }
  return { manifest, entryText };
}

function nameRefusal(name: string, reserved: readonly string[]): string | null {
  if (name.length > TOOL_LIMITS.nameChars || !SKILL_NAME_RULE.test(name)) {
    return `"${name}" is not a tool name: lowercase words joined by single hyphens, at most ${TOOL_LIMITS.nameChars} characters`;
  }
  if (reserved.some((prefix) => name === prefix || name.startsWith(`${prefix}-`))) {
    return `"${name}" collides with a built-in tool name`;
  }
  return null;
}

function inputRefusal(input: IToolInput): string | null {
  const why = entryRefusal(input.fields.entry);
  if (why !== null) {
    return why;
  }
  const size = Buffer.byteLength(input.entryText, "utf8");
  return size > TOOL_LIMITS.entryBytes ? `the entry is ${size} bytes, over ${TOOL_LIMITS.entryBytes}` : null;
}

function seal(fields: ToolManifestFields, version: number, createdAt: string, entryText: string): ToolManifest {
  const draft = {
    ...fields,
    timeout_seconds: fields.timeout_seconds ?? TOOL_LIMITS.defaultTimeoutSeconds,
    env: fields.env ?? [],
    version,
    created_at: createdAt,
  };
  return { ...draft, sha256: toolHash(draft as ToolManifest, entryText) } as ToolManifest;
}

function record(options: IToolWriteOptions, manifest: ToolManifest, entryText: string): void {
  if (options.recordVersion === undefined) {
    return;
  }
  try {
    const result = options.recordVersion("tool", manifest.name, JSON.stringify({ manifest, entry: entryText }), { author: manifest.created_by, source: "tool" });
    void Promise.resolve(result).catch((error: unknown) => console.warn(`script tools: the history of "${manifest.name}" was not recorded: ${reason(error)}`));
  } catch (error) {
    console.warn(`script tools: the history of "${manifest.name}" was not recorded: ${reason(error)}`);
  }
}

function write(folder: string, manifest: ToolManifest, entryText: string, before: ToolRead | null, oldEntry: string | null): ToolRead {
  const put = (m: ToolManifest, text: string): void => {
    writeFileAtomic(join(folder, m.entry), text);
    writeFileAtomic(join(folder, MANIFEST_FILE), `${JSON.stringify(m, null, 2)}\n`);
  };
  try {
    put(manifest, entryText);
    if (oldEntry !== null && oldEntry !== manifest.entry) {
      rmSync(join(folder, oldEntry), { force: true });
    }
    return readToolFolder(folder);
  } catch (error) {
    if (before === null) {
      rmSync(folder, { recursive: true, force: true });
    } else {
      if (manifest.entry !== before.manifest.entry) {
        rmSync(join(folder, manifest.entry), { force: true });
      }
      put(before.manifest, before.entryText);
    }
    throw new Error(`the tool did not load: ${reason(error)}`);
  }
}

export function createTool(scope: ToolScope, roots: IToolRoots, input: IToolInput, options: IToolWriteOptions = {}): ToolRead {
  const dir = toolsDirOf(scope, roots);
  const name = input.fields.name;
  const refusal = nameRefusal(name, options.reservedNames ?? []) ?? inputRefusal(input);
  if (refusal !== null) {
    throw new Error(refusal);
  }
  for (const other of [ToolScope.user, ToolScope.project] as const) {
    if (other === ToolScope.project && roots.projectRoot === null) {
      continue;
    }
    if (existsSync(join(toolsDirOf(other, roots), name))) {
      throw new Error(`a tool named "${name}" already exists in the ${other} scope`);
    }
  }
  const manifest = seal(input.fields, 1, input.fields.created_at ?? new Date().toISOString(), input.entryText);
  const read = write(join(dir, name), manifest, input.entryText, null, null);
  record(options, read.manifest, read.entryText);
  return read;
}

/** Replace a tool explicitly: the version goes up by one and the hash is computed again. */
export function updateTool(scope: ToolScope, roots: IToolRoots, input: IToolInput, options: IToolWriteOptions = {}): ToolRead {
  const folder = join(toolsDirOf(scope, roots), input.fields.name);
  if (!existsSync(join(folder, MANIFEST_FILE))) {
    throw new Error(`no tool named "${input.fields.name}" exists in the ${scope} scope`);
  }
  const refusal = inputRefusal(input);
  if (refusal !== null) {
    throw new Error(refusal);
  }
  const before = readToolFolder(folder);
  const manifest = seal({ ...input.fields, created_at: before.manifest.created_at }, before.manifest.version + 1, before.manifest.created_at, input.entryText);
  const read = write(folder, manifest, input.entryText, before, before.manifest.entry);
  record(options, read.manifest, read.entryText);
  return read;
}

/** Set or clear the `skill` link of a tool: the manifest is sealed again (the hash covers it) and the version goes up by one, like an update; rolls back on a failed read-back. */
export function relinkTool(scope: ToolScope, roots: IToolRoots, name: string, skill: string | null, options: IToolWriteOptions = {}): ToolRead {
  const folder = join(toolsDirOf(scope, roots), name);
  if (!existsSync(join(folder, MANIFEST_FILE))) {
    throw new Error(`no tool named "${name}" exists in the ${scope} scope`);
  }
  const before = readToolFolder(folder);
  const { sha256: _hash, version: _version, skill: _skill, ...rest } = before.manifest;
  const fields = (skill === null ? rest : { ...rest, skill }) as ToolManifestFields;
  const manifest = seal(fields, before.manifest.version + 1, before.manifest.created_at, before.entryText);
  const read = write(folder, manifest, before.entryText, before, before.manifest.entry);
  record(options, read.manifest, read.entryText);
  return read;
}

export function deleteTool(scope: ToolScope, roots: IToolRoots, name: string): void {
  const dir = toolsDirOf(scope, roots);
  const folder = resolve(dir, name);
  const inside = relative(dir, folder);
  if (name === "" || inside === "" || inside.startsWith("..") || inside.includes("/") || inside.includes("\\")) {
    throw new Error(`"${name}" is not a tool folder inside ${dir}`);
  }
  if (!existsSync(folder)) {
    throw new Error(`no tool named "${name}" exists in the ${scope} scope`);
  }
  rmSync(folder, { recursive: true, force: true });
}
