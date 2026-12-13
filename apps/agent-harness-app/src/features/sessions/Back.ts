// The Back button of a sub-agent's session, as a decision: where it goes, or that there is no button (docs/APP.md, "Back to the parent chat").

export const BackKind = { Tab: "tab", Route: "route" } as const;
export type BackKind = (typeof BackKind)[keyof typeof BackKind];

export type BackTarget = { readonly kind: BackKind; readonly parentId: string };

export type BackInput = {
  /** The session's `parent_session_id`, null for a root chat. */
  readonly parentId: string | null;
  /** The parent could be read (false while unknown, and when it is deleted). */
  readonly parentFound: boolean;
  /** The chat workspace whose tab the session is shown in, null when the session has the screen to itself. */
  readonly workspaceId: string | null;
};

/** No target: no parent or a parent that is gone. A tab of the parent's own workspace goes to that workspace's Chat tab; anything else navigates to the parent. */
export function backTarget({ parentId, parentFound, workspaceId }: BackInput): BackTarget | null {
  if (parentId === null || !parentFound) {
    return null;
  }
  return { kind: workspaceId === parentId ? BackKind.Tab : BackKind.Route, parentId };
}

/** Alt+Left, but never from a field where it moves the caret. */
export function isBackKey(event: { readonly key: string; readonly altKey: boolean; readonly ctrlKey: boolean; readonly metaKey: boolean; readonly shiftKey: boolean; readonly target: unknown }): boolean {
  const target = event.target as { readonly tagName?: string; readonly isContentEditable?: boolean } | null;
  const typing = target?.isContentEditable === true || ["INPUT", "TEXTAREA", "SELECT"].includes(target?.tagName ?? "");
  return event.key === "ArrowLeft" && event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && !typing;
}
