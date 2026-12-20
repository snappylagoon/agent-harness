
export const BackKind = { Tab: "tab", Route: "route" } as const;
export type BackKind = (typeof BackKind)[keyof typeof BackKind];

export type BackTarget = { readonly kind: BackKind; readonly parentId: string };

export type BackInput = {
  readonly parentId: string | null;
  readonly parentFound: boolean;
  readonly workspaceId: string | null;
};

export function backTarget({ parentId, parentFound, workspaceId }: BackInput): BackTarget | null {
  if (parentId === null || !parentFound) {
    return null;
  }
  return { kind: workspaceId === parentId ? BackKind.Tab : BackKind.Route, parentId };
}

export function isBackKey(event: { readonly key: string; readonly altKey: boolean; readonly ctrlKey: boolean; readonly metaKey: boolean; readonly shiftKey: boolean; readonly target: unknown }): boolean {
  const target = event.target as { readonly tagName?: string; readonly isContentEditable?: boolean } | null;
  const typing = target?.isContentEditable === true || ["INPUT", "TEXTAREA", "SELECT"].includes(target?.tagName ?? "");
  return event.key === "ArrowLeft" && event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && !typing;
}
