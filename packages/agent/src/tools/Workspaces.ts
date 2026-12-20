import { isAbsolute, join, relative, resolve } from "node:path";

import { sessionIdOfConversation } from "@agent-harness/core";
import type { AiCaller } from "@agent-harness/core";


export const WORKSPACES_ENV = "AGENT_HARNESS_WORKSPACES_DIR";

export const SHARED_WORKSPACE = "shared";

export type ToolCallContext = {
  readonly conversationId: string | null;
  readonly sessionId: string | null;
  readonly caller: AiCaller | null;
};

export const WorkspaceAccess = { Ask: "ask", Full: "full" } as const;
export type WorkspaceAccess = (typeof WorkspaceAccess)[keyof typeof WorkspaceAccess];

export type WorkspaceFolder = { readonly path: string; readonly access: WorkspaceAccess };

export type WorkspaceFolders = (context?: ToolCallContext) => readonly WorkspaceFolder[];

export type WorkspaceFolderOverride = (context: ToolCallContext) => string | undefined;

export type WorkspaceResolver = (context: ToolCallContext) => string;

export type WorkspaceBaseOverride = (context: ToolCallContext) => string | undefined;

export function toolCallContext(conversationId: string | null | undefined, caller: AiCaller | null | undefined = null): ToolCallContext {
  const id = conversationId ?? null;
  return { conversationId: id, sessionId: id === null ? null : sessionIdOfConversation(id), caller: caller ?? null };
}

function folderName(context: ToolCallContext): string {
  const id = context.sessionId;
  return id !== null && /^[A-Za-z0-9_-]{1,100}$/.test(id) ? id : SHARED_WORKSPACE;
}

export function workspaceBase(
  sources: { readonly option?: string | undefined; readonly env?: string | undefined; readonly fallback: string },
  context?: ToolCallContext,
  override?: WorkspaceBaseOverride,
): string {
  const chosen = (context !== undefined ? override?.(context) : undefined) || sources.option || sources.env || sources.fallback;
  return resolve(chosen);
}

export function sessionWorkspaces(sources: {
  readonly option?: string | undefined;
  readonly env?: string | undefined;
  readonly fallback: string;
  readonly override?: WorkspaceBaseOverride;
  readonly folder?: WorkspaceFolderOverride;
}): WorkspaceResolver {
  return (context) => {
    const own = sources.folder?.(context);
    return own !== undefined && own !== "" ? resolve(own) : join(workspaceBase(sources, context, sources.override), folderName(context));
  };
}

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
