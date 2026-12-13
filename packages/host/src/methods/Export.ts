/**
 * `exportSession`: the transcript of a timeline written into the session's working folder (`/export`).
 *
 * The sessions layer renders it (redacted, `renderSessionExport`); this file decides where it goes: the folder the mounted file tools
 * work in for this session (`sessionWorkspace`), made now when it is not there. The name is a plain file name (`export-<date>-<id>.md`
 * unless the caller gives one), never a path, and an existing file is never overwritten: a number is added until the name is free.
 * Without a file tool there is no folder, and the export is refused (`no_workspace`).
 *
 *     rendering --> resolving folder --no file tool--> refused no_workspace
 *         |--bad name--> refused invalid_export_name
 *     writing (exclusive create; a taken name gets "-2", "-3", ...) --> done { path, bytes, format }
 */

import { mkdirSync, openSync, closeSync, writeSync } from "node:fs";
import { basename, dirname, extname, join, resolve, sep } from "node:path";

import { SessionActionErrorCode, assertNever } from "@agent-harness/core";
import type { AiCaller } from "@agent-harness/core";
import { SessionRefused } from "@agent-harness/sessions/services";
import { ExportFormat, renderSessionExport } from "@agent-harness/sessions/services";
import type { IHost } from "../Host";
import { sessionWorkspace } from "../Workspace";

export type ExportSessionInput = {
  readonly caller: AiCaller;
  readonly sessionId: string;
  readonly timelineId?: string | null;
  /** `markdown` (the default) or `json`. */
  readonly format?: ExportFormat;
  /** A plain file name (no folder part); the extension of the format is added when it has none. */
  readonly name?: string | null;
};

export type ExportSessionOutput = { readonly path: string; readonly bytes: number; readonly format: ExportFormat };

const PLAIN_NAME = /^[A-Za-z0-9][A-Za-z0-9._ -]{0,99}$/;
/** The most numbered names tried before giving up. */
const MAX_SUFFIX = 999;

const extensionOf = (format: ExportFormat): string => {
  switch (format) {
    case ExportFormat.Markdown:
      return ".md";
    case ExportFormat.Json:
      return ".json";
    default:
      return assertNever(format, "export format");
  }
};

/** The file name the export is given: the caller's, checked and given the format's extension, or the dated default. */
export function exportFileName(given: string | null | undefined, format: ExportFormat, sessionId: string, at: Date): string {
  const extension = extensionOf(format);
  if (given === undefined || given === null || given.trim() === "") {
    return `export-${at.toISOString().slice(0, 10)}-${sessionId.replaceAll("-", "").slice(0, 8)}${extension}`;
  }
  const name = given.trim();
  if (!PLAIN_NAME.test(name) || name.includes("..") || /[. ]$/.test(name)) {
    throw new SessionRefused(SessionActionErrorCode.InvalidExportName, "the name is a plain file name: letters, digits, dots, spaces, - and _, with no folder part");
  }
  return extname(name).toLowerCase() === extension ? name : `${name}${extension}`;
}

/** The name with `-n` before its extension. */
const numbered = (name: string, n: number): string => {
  const extension = extname(name);
  return `${name.slice(0, name.length - extension.length)}-${n}${extension}`;
};

export async function exportSessionOf(host: IHost, input: ExportSessionInput): Promise<ExportSessionOutput> {
  const format = input.format ?? ExportFormat.Markdown;
  const rendered = await host.withEnv((env) => renderSessionExport(env, { caller: input.caller, sessionId: input.sessionId, timelineId: input.timelineId ?? null, format }));
  const folder = sessionWorkspace(host.kernel.root, input.sessionId);
  if (folder === null) {
    throw new SessionRefused(SessionActionErrorCode.NoWorkspace, "this session has no working folder: no file tool is mounted, so there is nowhere to write the export");
  }
  const name = exportFileName(input.name, format, input.sessionId, rendered.at);
  const base = resolve(folder);
  mkdirSync(base, { recursive: true });
  const bytes = Buffer.from(rendered.content, "utf8");
  for (let n = 1; n <= MAX_SUFFIX + 1; n += 1) {
    const path = resolve(join(base, n === 1 ? name : numbered(name, n)));
    // the escape check the file tools make: the file is directly in the folder, whatever the name held
    if (dirname(path) !== base || !path.startsWith(`${base}${sep}`) || basename(path) !== (n === 1 ? name : numbered(name, n))) {
      throw new SessionRefused(SessionActionErrorCode.InvalidExportName, "the name does not stay in the working folder");
    }
    let descriptor: number;
    try {
      // exclusive: a file that is there is never overwritten
      descriptor = openSync(path, "wx");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") {
        continue;
      }
      throw error;
    }
    try {
      writeSync(descriptor, bytes);
    } finally {
      closeSync(descriptor);
    }
    return { path, bytes: bytes.length, format };
  }
  throw new SessionRefused(SessionActionErrorCode.InvalidExportName, `${MAX_SUFFIX} files of that name are already in the working folder: choose another name`);
}
