import { existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { ToolEventKind, ToolState, newTool, reduceTool } from "./Lifecycle";
import type { ToolLifecycle } from "./Lifecycle";
import type { IToolEntry } from "./Scopes";

/**
 * The lifecycle state of a tool on disk. A tool folder that loads (the manifest by its schema, the entry present, the hash matching) has been validated and
 * is active, unless the marker file `.disabled` is in its folder (the marker is not part of the hash, so a disable and an enable are not a change of the tool).
 * A folder that does not load is `failed` with the reason of the loader. The states come from the one reducer, `reduceTool`.
 */

export const DISABLED_MARKER = ".disabled";

export const isDisabled = (folder: string): boolean => existsSync(join(folder, DISABLED_MARKER));

export function setDisabled(folder: string, disabled: boolean): void {
  if (disabled) {
    writeFileSync(join(folder, DISABLED_MARKER), "");
  } else {
    rmSync(join(folder, DISABLED_MARKER), { force: true });
  }
}

export function lifecycleOf(entry: IToolEntry): ToolLifecycle {
  if (entry.tool === null) {
    const draft = newTool(0, "");
    return reduceTool(draft, { kind: ToolEventKind.hashMismatch, version: 0, hash: "", reason: entry.error ?? "the tool did not load" }) ?? draft;
  }
  const { version, sha256 } = entry.tool.manifest;
  let state: ToolLifecycle | null = newTool(version, sha256);
  state = reduceTool(state, { kind: ToolEventKind.validated, version, hash: sha256 });
  state = reduceTool(state, { kind: ToolEventKind.activated, version });
  if (isDisabled(entry.folder)) {
    state = reduceTool(state, { kind: ToolEventKind.disabled, version });
  }
  return state ?? newTool(version, sha256);
}

/** Why a tool in this state is not run or offered, in words for the model. */
export function notRunnableReason(name: string, state: ToolLifecycle): string {
  switch (state.kind) {
    case ToolState.disabled:
      return `the tool "${name}" is disabled: enable it with tool_write op enable`;
    case ToolState.failed:
      return `the tool "${name}" did not load and is not run: ${state.reason}`;
    default:
      return `the tool "${name}" is not active (state ${state.kind})`;
  }
}
