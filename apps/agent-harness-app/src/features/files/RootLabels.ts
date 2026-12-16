// How the explorer names its roots and explains an empty answer (docs/APP.md, "Right sidebar"). Pure, so a table test proves it.

export type RootLike = { readonly name: string; readonly kind?: "project" | "repo" | "granted" | undefined; readonly branch?: string | null | undefined };
export type TaskFolderInfo = { readonly name: string; readonly missing: boolean };

/** The label of a root: "Project root" for the project folder, `<repo> (<branch>)` for a task folder worktree with a branch, else its name. */
export const rootLabel = (root: RootLike): string => {
  if (root.kind === "project") {
    return "Project root";
  }
  return root.branch === undefined || root.branch === null || root.branch === "" ? root.name : `${root.name} (${root.branch})`;
};

/** The text of an empty roots list: it says when the bound task folder is gone. */
export const emptyRootsText = (taskFolder: TaskFolderInfo | undefined): string =>
  taskFolder?.missing === true ? `The task folder ${taskFolder.name} is missing.` : "This project has no folder to show.";
