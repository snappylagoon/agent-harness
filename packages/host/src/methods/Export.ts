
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
  readonly format?: ExportFormat;
  readonly name?: string | null;
};

export type ExportSessionOutput = { readonly path: string; readonly bytes: number; readonly format: ExportFormat };

const PLAIN_NAME = /^[A-Za-z0-9][A-Za-z0-9._ -]{0,99}$/;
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
    if (dirname(path) !== base || !path.startsWith(`${base}${sep}`) || basename(path) !== (n === 1 ? name : numbered(name, n))) {
      throw new SessionRefused(SessionActionErrorCode.InvalidExportName, "the name does not stay in the working folder");
    }
    let descriptor: number;
    try {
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
