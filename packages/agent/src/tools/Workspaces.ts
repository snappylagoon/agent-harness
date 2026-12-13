import { isAbsolute, join, relative, resolve } from "node:path";

import { sessionIdOfConversation } from "@agent-harness/core";
import type { AiCaller } from "@agent-harness/core";

/**
 * A working folder per session, under one base folder.
 *
 * The file tools resolve their folder per call from the session that made it: `<base>/<session id>`, the session's own id (it
 * is stable; a title is not), created on the first tool call that needs it. A call that belongs to no session (a tool run
 * outside one) gets `<base>/shared`.
 *
 * The folder of a call is, first that is set: `folder(context)` (an absolute folder used as the working folder itself: a project's
 * folder, or one of its task folders, see `projectFolder`), else `<base>/<session id>` as above. Where the base comes from, first
 * that is set (`workspaceBase`):
 *
 * 1. `override(context)`: the hook for a per-session choice of base, given the call's context (unused until a session setting
 *    feeds it);
 * 2. the `workspaces` option of the tools plugin (or the host's);
 * 3. the environment variable `AGENT_HARNESS_WORKSPACES_DIR`;
 * 4. `<data dir>/workspaces`.
 */

/** The environment variable that names the base folder of the working folders. */
export const WORKSPACES_ENV = "AGENT_HARNESS_WORKSPACES_DIR";

/** The folder name of a call that belongs to no session. */
export const SHARED_WORKSPACE = "shared";

/** What a tool call knows of where it runs: the session (a conversation id is its id without dashes) and who asked. */
export type ToolCallContext = {
  readonly conversationId: string | null;
  /** The session's id, dashes in: the folder's name. Null for a call outside a session. */
  readonly sessionId: string | null;
  readonly caller: AiCaller | null;
};

/** What the model may do in a folder a person added: `ask` is the usual approval for a write, `full` writes there without asking. */
export const WorkspaceAccess = { Ask: "ask", Full: "full" } as const;
export type WorkspaceAccess = (typeof WorkspaceAccess)[keyof typeof WorkspaceAccess];

/** A folder a person gave the file tools besides the session's own: an absolute path, and what the model may do there. */
export type WorkspaceFolder = { readonly path: string; readonly access: WorkspaceAccess };

/** The folders given now, read on each tool call; the call's context (when the caller has one) lets a hook add a session's own. */
export type WorkspaceFolders = (context?: ToolCallContext) => readonly WorkspaceFolder[];

/** An absolute folder a session works in itself (it wins over `<base>/<session id>`), or undefined for the usual one. */
export type WorkspaceFolderOverride = (context: ToolCallContext) => string | undefined;

/** The absolute folder a call's file tools work in. */
export type WorkspaceResolver = (context: ToolCallContext) => string;

/** A per-session base folder, or undefined to use the configured one. */
export type WorkspaceBaseOverride = (context: ToolCallContext) => string | undefined;

/** The context of a call given its conversation id and caller. */
export function toolCallContext(conversationId: string | null | undefined, caller: AiCaller | null | undefined = null): ToolCallContext {
  const id = conversationId ?? null;
  return { conversationId: id, sessionId: id === null ? null : sessionIdOfConversation(id), caller: caller ?? null };
}

/** A session id as a folder name: ids from outside are kept to letters, digits, `-` and `_`, so a name never climbs out of the base. */
function folderName(context: ToolCallContext): string {
  const id = context.sessionId;
  return id !== null && /^[A-Za-z0-9_-]{1,100}$/.test(id) ? id : SHARED_WORKSPACE;
}

/** The base: the override, else `option`, else `env`, else `fallback`; absolute. */
export function workspaceBase(
  sources: { readonly option?: string | undefined; readonly env?: string | undefined; readonly fallback: string },
  context?: ToolCallContext,
  override?: WorkspaceBaseOverride,
): string {
  const chosen = (context !== undefined ? override?.(context) : undefined) || sources.option || sources.env || sources.fallback;
  return resolve(chosen);
}

/** The resolver for `<base>/<session id>`, the base chosen as `workspaceBase` says. */
export function sessionWorkspaces(sources: {
  readonly option?: string | undefined;
  readonly env?: string | undefined;
  readonly fallback: string;
  readonly override?: WorkspaceBaseOverride;
  /** The session's own folder, used as the working folder itself; undefined: `<base>/<session id>`. */
  readonly folder?: WorkspaceFolderOverride;
}): WorkspaceResolver {
  return (context) => {
    const own = sources.folder?.(context);
    return own !== undefined && own !== "" ? resolve(own) : join(workspaceBase(sources, context, sources.override), folderName(context));
  };
}

/**
 * The working folder of a session bound to a project: the project's root when `workspace` is null, else the task folder
 * `<root>/workspaces/<workspace>`. A workspace name is a plain name (letters, digits, `.`, `_`, `-`; no separator, not `.` or `..`)
 * and the result must stay inside `<root>/workspaces`; anything else throws.
 */
export function projectFolder(binding: { readonly projectRoot: string; readonly workspace: string | null }): string {
  const root = resolve(binding.projectRoot);
  if (binding.workspace === null) {
    return root;
  }
  const name = binding.workspace;
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(name)) {
    throw new Error(`the workspace name "${name}" is not a plain name`);
  }
  const holder = join(root, "workspaces");
  const folder = join(holder, name);
  const inside = relative(holder, folder);
  if (inside === "" || inside.startsWith("..") || isAbsolute(inside)) {
    throw new Error(`the workspace "${name}" is outside the project's workspaces folder`);
  }
  return folder;
}
