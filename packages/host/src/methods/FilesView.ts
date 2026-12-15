/**
 * `files.view` (docs/specs/2026-12-15-codemirror-file-viewer-plan.md): the text of one file inside a folder granted to a session or a project, for the file viewer.
 * (`files.read` is the attachment byte download, so this one is `view`.) Roots and refusals are those of `files.tree`: a path is served only when its real location
 * is inside a real root, so `..`, a link out, a folder and a missing path are refused `path_not_granted`. A NUL byte in the first bytes is refused `binary_file`, a file
 * over the cap `file_too_large`, never with content. The text is UTF-8 with a BOM stripped (`bom`) and is otherwise unchanged.
 */

import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import { resolve } from "node:path";

import { AiErrorCode, BINARY_SNIFF_BYTES, FILE_VIEW_DEFAULT_BYTES, FILE_VIEW_MAX_BYTES, LineEnding } from "@agent-harness/core";
import type { AiCaller } from "@agent-harness/core";
import { SessionRefused } from "@agent-harness/sessions/services";

import type { IHost } from "../Host";
import { insideRoot, realOf, refused, rootsOf } from "./FilesTree";

export type FilesViewInput = {
  readonly caller: AiCaller;
  readonly sessionId?: string | undefined;
  readonly projectId?: string | undefined;
  readonly path: string;
  readonly maxBytes?: number | undefined;
};
export type FilesViewOutput = {
  readonly path: string;
  readonly content: string;
  readonly size: number;
  readonly mtimeMs: number;
  readonly truncated: false;
  readonly encoding: "utf8";
  readonly bom: boolean;
  readonly lineEnding: LineEnding;
};

const BOM = "\uFEFF";

function lineEndingOf(text: string): LineEnding {
  const crlf = (text.match(/\r\n/g) ?? []).length;
  const lf = (text.match(/\n/g) ?? []).length - crlf;
  if (crlf === 0) {
    return LineEnding.Lf;
  }
  return lf === 0 ? LineEnding.Crlf : LineEnding.Mixed;
}

export async function filesView(host: IHost, input: FilesViewInput): Promise<FilesViewOutput> {
  const roots = await rootsOf(host, input);
  const path = resolve(input.path);
  const real = realOf(path);
  if (real === null || !roots.some((root) => insideRoot(realOf(root.path) as string, real))) {
    throw refused(input.path);
  }
  const maxBytes = Math.min(Math.max(1, Math.floor(input.maxBytes ?? FILE_VIEW_DEFAULT_BYTES)), FILE_VIEW_MAX_BYTES);
  const fd = openSync(real, "r");
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) {
      throw refused(input.path);
    }
    const head = Buffer.alloc(Math.min(BINARY_SNIFF_BYTES, stat.size));
    const got = readSync(fd, head, 0, head.length, 0);
    if (head.subarray(0, got).includes(0)) {
      throw new SessionRefused(AiErrorCode.BinaryFile, `'${input.path}' is a binary file`);
    }
    if (stat.size > maxBytes) {
      throw new SessionRefused(AiErrorCode.FileTooLarge, `'${input.path}' holds ${stat.size} bytes, more than the ${maxBytes} allowed`, { size: stat.size, maxBytes });
    }
    const bytes = Buffer.alloc(stat.size);
    let filled = 0;
    while (filled < bytes.length) {
      const n = readSync(fd, bytes, filled, bytes.length - filled, filled);
      if (n === 0) {
        break;
      }
      filled += n;
    }
    const decoded = bytes.subarray(0, filled).toString("utf8");
    const bom = decoded.startsWith(BOM);
    const content = bom ? decoded.slice(BOM.length) : decoded;
    return { path, content, size: stat.size, mtimeMs: stat.mtimeMs, truncated: false, encoding: "utf8", bom, lineEnding: lineEndingOf(content) };
  } finally {
    closeSync(fd);
  }
}
