
import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";

import { AiErrorCode, BINARY_SNIFF_BYTES, FILE_VIEW_DEFAULT_BYTES, FILE_VIEW_MAX_BYTES, LineEnding } from "@agent-harness/core";
import type { AiCaller } from "@agent-harness/core";
import { SessionAction, SessionNotFound, SessionRefused, loadSession } from "@agent-harness/sessions/services";

import type { IHost } from "../Host";
import { loadBinding, projectHarnessCwd } from "../ProjectBinding";
import { sessionWorkspace } from "../Workspace";
import { taskFolderRoots } from "./FilesTaskFolder";
import { insideRoot, realOf, refused, rootsOf } from "./FilesTree";

export type FilesViewInput = {
  readonly caller: AiCaller;
  readonly sessionId?: string | undefined;
  readonly projectId?: string | undefined;
  readonly turnId?: string | undefined;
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

async function transcriptScope(host: IHost, input: FilesViewInput, turnId: string) {
  const { caller, sessionId } = input;
  if (sessionId === undefined || input.projectId !== undefined) throw refused(input.path);
  const { cwd, binding } = await host.withReadEnv(async (env) => {
    const session = await loadSession(env, sessionId, caller, { action: SessionAction.View });
    const turn = await env.uow.turns.get(turnId);
    if (turn === null || turn.sessionId !== session.id) {
      throw new SessionNotFound("turn_not_found", "Turn not found in this session");
    }
    const binding = await loadBinding(env.uow, session);
    const recorded = turn.snapshot["workspace_cwd"];
    const cwd = recorded === null || typeof recorded === "string"
      ? recorded
      : binding === null ? sessionWorkspace(host.kernel.root, session.id) : projectHarnessCwd(binding);
    return { cwd, binding };
  }, "files.view.transcript");

  const slashed = input.path.replaceAll("\\", "/");
  const absolute = isAbsolute(input.path);
  // Network, device and drive-relative paths have no workspace-relative meaning.
  const drive = /^[a-z]:\//i.test(slashed);
  if (slashed.startsWith("//") || (drive && !absolute) || slashed.slice(drive ? 2 : 0).includes(":") ||
      (process.platform === "win32" && slashed.startsWith("/"))) {
    throw refused(input.path);
  }
  const path = absolute ? resolve(input.path) : cwd !== null && isAbsolute(cwd) ? resolve(cwd, input.path) : null;
  if (path === null) throw refused(input.path);

  const projectId = binding?.projectId;
  const roots = binding?.workspace != null
    ? (await taskFolderRoots(host, caller, sessionId, binding.projectId))?.roots ?? []
    : await rootsOf(host, { caller, sessionId, projectId });
  return { path, roots };
}

export async function filesView(host: IHost, input: FilesViewInput): Promise<FilesViewOutput> {
  const { roots, path } = input.turnId === undefined
    ? { roots: await rootsOf(host, input), path: resolve(input.path) }
    : await transcriptScope(host, input, input.turnId);
  const real = realOf(path);
  if (real === null || !roots.some((root) => {
    const granted = realOf(root.path);
    return granted !== null && insideRoot(granted, real);
  })) {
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
