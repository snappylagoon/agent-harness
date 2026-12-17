import { mkdir, open, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join, relative } from "node:path";

import { AiFileSchema } from "@agent-harness/core";
import { z } from "zod";

import { AiToolAccess, AiToolErrorKind } from "./Contract";
import { BuiltinTool, FileReadOp, FileWriteOp } from "./BuiltinNames";
import { EditSchema, runEdit } from "./EditFile";
import { SKIPPED, holdsSecrets, posix } from "./FilePaths";
import type { Workspace } from "./FilePaths";
import { fnmatchCase } from "./Fnmatch";
import { AiToolFailure, AiToolFiles, validationMessage } from "./Local";
import type { AiToolContext, LocalRuntime } from "./Local";
import { MAX_VIEW_IMAGE_BYTES, sniffImage } from "./ViewImage";
import type { WriteGate } from "./WriterGate";

/**
 * The two file tools of the working folder, each with an `op` (one tool per access, so the approval is set per tool):
 *
 * | Tool | `op` | Access | Approval |
 * |---|---|---|---|
 * | `file_read` | `list(path, pattern, recursive, limit)`, `read(path, offset, max_characters)`, `image(path)` | read | none |
 * | `file_write` | `write(path, content, overwrite)`, `edit(path, old_text, new_text, replace_all)` (`EditFile.ts`) | **delete** (a write may overwrite) | **call**: a person approves each call |
 *
 * Each op keeps its own argument names and result. The model is shown one flat shape (`op` and the fields of all its ops); the op's own
 * strict schema refuses a field of another op (`invalid_input`).
 */

const READ_OPS = Object.values(FileReadOp) as [FileReadOp, ...FileReadOp[]];
const WRITE_OPS = Object.values(FileWriteOp) as [FileWriteOp, ...FileWriteOp[]];

const isDirectory = (path: string): Promise<boolean> =>
  stat(path).then(
    (found) => found.isDirectory(),
    () => false,
  );

const exists = (path: string): Promise<boolean> =>
  stat(path).then(
    () => true,
    () => false,
  );

/** The walk of a long listing gives the event loop a turn after this many entries. */
export const LIST_YIELD_EVERY = 200;
const yieldToLoop = (): Promise<void> => new Promise((done) => setImmediate(done));

async function readHead(file: string, bytes: number): Promise<Buffer> {
  const handle = await open(file, "r");
  try {
    const buffer = Buffer.alloc(bytes);
    const { bytesRead } = await handle.read(buffer, 0, bytes, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

const ListSchema = z.strictObject({
  path: z.string().default("."),
  pattern: z.string().default("*"),
  recursive: z.boolean().default(false),
  limit: z.number().int().default(200),
});
const ImageSchema = z.strictObject({ path: z.string() });
const WriteSchema = z.strictObject({ path: z.string(), content: z.string(), overwrite: z.boolean().default(false) });

/** The fields of an op: the ones the model gave (a field it left out is not there). */
function fieldsOf(input: Record<string, unknown>): Record<string, unknown> {
  const { op: _op, ...rest } = input;
  return Object.fromEntries(Object.entries(rest).filter(([, value]) => value !== undefined));
}

function parsed<S extends z.ZodType>(op: string, schema: S, input: Record<string, unknown>): z.output<S> {
  const asked = schema.safeParse(fieldsOf(input));
  if (!asked.success) {
    throw new AiToolFailure(AiToolErrorKind.Input, "invalid_input", `${op}: ${validationMessage(asked.error)}`);
  }
  return asked.data;
}

async function list(workspace: Workspace, { path, pattern, recursive, limit }: z.output<typeof ListSchema>): Promise<string> {
  const folder = workspace.inside(path);
  if (!(await isDirectory(folder))) {
    throw new AiToolFailure(AiToolErrorKind.Input, "not_a_folder", `'${path}' is not a folder`);
  }
  const entries: string[] = [];
  let sinceYield = 0;
  const walk = async (directory: string): Promise<void> => {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const full = join(directory, entry.name);
      if (SKIPPED.has(entry.name)) {
        continue;
      }
      entries.push(full);
      sinceYield += 1;
      if (sinceYield >= LIST_YIELD_EVERY) {
        sinceYield = 0;
        await yieldToLoop();
      }
      if (recursive && entry.isDirectory()) {
        await walk(full);
      }
    }
  };
  await walk(folder);
  // by relative path, ignoring case, so the listing is the same on every platform
  entries.sort((a, b) => {
    const left = posix(relative(folder, a)).toLowerCase();
    const right = posix(relative(folder, b)).toLowerCase();
    return left < right ? -1 : left > right ? 1 : 0;
  });
  const found: string[] = [];
  for (const entry of entries) {
    if (!fnmatchCase(basename(entry), pattern)) {
      continue;
    }
    found.push(workspace.relativePath(entry) + ((await isDirectory(entry)) ? "/" : ""));
    if (found.length >= limit) {
      found.push(`... (stopped at ${limit})`);
      break;
    }
  }
  return found.join("\n") || "(nothing matches)";
}

async function read(workspace: Workspace, maxChars: number, { path, offset, max_characters: maxCharacters }: { path: string; offset: number; max_characters: number }): Promise<string> {
  const file = workspace.inside(path);
  let isFile = false;
  try {
    isFile = (await stat(file)).isFile();
  } catch {
    isFile = false;
  }
  if (!isFile) {
    const hint = (await isDirectory(file)) ? "; it is a folder, use file_read op list to see what it holds" : "";
    throw new AiToolFailure(AiToolErrorKind.Input, "not_a_file", `'${path}' is not a file${hint}`);
  }
  if (holdsSecrets(workspace.insideRoot(file))) {
    // a read is never asked about, so what it may read must not hold secrets (tokens in a remote, a `.env`)
    throw new AiToolFailure(AiToolErrorKind.Denied, "secret_path", `'${path}' is not readable`);
  }
  const wanted = Math.min(maxCharacters, maxChars);
  const start = Math.max(0, offset);
  let text: string;
  try {
    // only as far as asked: a read never loads a whole large file (a character is at most four bytes)
    const head = await readHead(file, (start + wanted + 1) * 4);
    text = new TextDecoder("utf-8", { fatal: true }).decode(head, { stream: true }).slice(0, start + wanted + 1);
  } catch {
    throw new AiToolFailure(AiToolErrorKind.Input, "not_text", `'${path}' is not UTF-8 text`);
  }
  const chunk = text.slice(start, start + wanted);
  const more = text.length > start + wanted;
  return chunk + (more ? `\n... (more; read on from offset ${start + chunk.length})` : "");
}

async function image(workspace: Workspace, { path }: z.output<typeof ImageSchema>): Promise<AiToolFiles> {
  const file = workspace.inside(path);
  let size = -1;
  try {
    const found = await stat(file);
    size = found.isFile() ? found.size : -1;
  } catch {
    size = -1;
  }
  if (size < 0) {
    throw new AiToolFailure(AiToolErrorKind.Input, "not_a_file", `'${path}' is not a file`);
  }
  if (holdsSecrets(workspace.insideRoot(file))) {
    throw new AiToolFailure(AiToolErrorKind.Denied, "secret_path", `'${path}' is not readable`);
  }
  if (size > MAX_VIEW_IMAGE_BYTES) {
    throw new AiToolFailure(AiToolErrorKind.Input, "image_too_large", `'${path}' is ${size} bytes; the largest image is ${MAX_VIEW_IMAGE_BYTES} bytes`);
  }
  const data = new Uint8Array(await readFile(file));
  const mediaType = sniffImage(data);
  if (mediaType === null) {
    throw new AiToolFailure(AiToolErrorKind.Input, "not_an_image", `'${path}' is not a PNG, JPEG, GIF or WebP image`);
  }
  return new AiToolFiles(`${workspace.relativePath(file)}: ${mediaType}, ${size} bytes (the image follows)`, [AiFileSchema.parse({ mediaType, source: { kind: "bytes", data } })]);
}

async function write(workspace: Workspace, { path, content, overwrite }: z.output<typeof WriteSchema>): Promise<string> {
  const file = workspace.inside(path);
  if (!overwrite && (await exists(file))) {
    throw new AiToolFailure(AiToolErrorKind.Input, "exists", `'${path}' exists; pass overwrite=true to replace it`);
  }
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, content, "utf-8");
  return `wrote ${content.length} characters to ${workspace.relativePath(file)}`;
}

/** Register `file_read` on `runtime`; `workspaceOf` gives the working folder of a call, `maxChars` is the most a `read` returns. */
export function registerFileRead(runtime: LocalRuntime, workspaceOf: (context: AiToolContext) => Workspace, maxChars: number): void {
  const ReadSchema = z.strictObject({ path: z.string(), offset: z.number().int().default(0), max_characters: z.number().int().default(maxChars) });
  runtime.tool({
    name: BuiltinTool.FileRead,
    description:
      "Read in your working folder. `op` `list`: the files and folders under the folder `path` (default `.`); folders end with `/`; `pattern` is a glob on the name, " +
      "such as `*.md`; `recursive` walks every folder below; at most `limit`. `op` `read`: a text file `path` (never a folder: `list` shows what a folder holds), from character `offset`, " +
      "at most `max_characters` of it. `op` `image`: look at the image file `path` (PNG, JPEG, GIF or WebP, at most 5 MB): the model is shown the picture itself, for example a screenshot you made.",
    // the shape the model sees is flat: `op` and the fields of all its ops, each op's own strict schema refuses the others'
    input: z.object({
      op: z.enum(READ_OPS).describe("`list`, `read` or `image`."),
      path: z.string().optional().describe("The folder (`list`, default `.`) or the file (`read`, `image`)."),
      pattern: z.string().optional().describe("For `list`: a glob on the name (default `*`)."),
      recursive: z.boolean().optional().describe("For `list`: walk every folder below (default false)."),
      limit: z.number().int().optional().describe("For `list`: the most entries (default 200)."),
      offset: z.number().int().optional().describe("For `read`: the character to start from (default 0)."),
      max_characters: z.number().int().optional().describe("For `read`: the most characters returned."),
    }),
    access: AiToolAccess.Read,
    run: async (input, context) => {
      const workspace = workspaceOf(context);
      switch (input.op) {
        case FileReadOp.List:
          return await list(workspace, parsed(input.op, ListSchema, input));
        case FileReadOp.Read:
          return await read(workspace, maxChars, parsed(input.op, ReadSchema, input));
        case FileReadOp.Image:
          return await image(workspace, parsed(input.op, ImageSchema, input));
      }
    },
  });
}

/** Register `file_write` on `runtime`: one access (delete), so one approval, for both ops. */
export function registerFileWrite(runtime: LocalRuntime, workspaceOf: (context: AiToolContext) => Workspace, gate: WriteGate = () => undefined): void {
  runtime.tool({
    name: BuiltinTool.FileWrite,
    description:
      "Change files in your working folder. `op` `write`: write the UTF-8 text file `path` with `content`, creating its folders; refuses to replace an existing file unless " +
      "`overwrite` is true. `op` `edit`: replace text in the existing UTF-8 file `path`: `old_text` must match exactly once (add surrounding " +
      "lines to make it unique) unless `replace_all` is true; `new_text` may be empty to delete. Active permissions, explicit rules and safety guards decide approval.",
    input: z.object({
      op: z.enum(WRITE_OPS).describe("`write` or `edit`."),
      path: z.string().optional().describe("The file."),
      content: z.string().optional().describe("For `write`: the text."),
      overwrite: z.boolean().optional().describe("For `write`: replace an existing file (default false)."),
      old_text: z.string().optional().describe("For `edit`: the text to replace."),
      new_text: z.string().optional().describe("For `edit`: the text to put in its place."),
      replace_all: z.boolean().optional().describe("For `edit`: replace every occurrence (default false)."),
    }),
    access: AiToolAccess.Delete,
    run: async (input, context) => {
      gate(context);
      const workspace = workspaceOf(context);
      switch (input.op) {
        case FileWriteOp.Write:
          return await write(workspace, parsed(input.op, WriteSchema, input));
        case FileWriteOp.Edit:
          return await runEdit(workspace, parsed(input.op, EditSchema, input));
      }
    },
  });
}
