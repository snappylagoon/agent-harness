
export type RootLike = { readonly name: string; readonly kind?: "project" | "repo" | "granted" | undefined; readonly branch?: string | null | undefined };
export type TaskFolderInfo = { readonly name: string; readonly missing: boolean };

export const rootLabel = (root: RootLike): string => {
  if (root.kind === "project") {
    return "Project root";
  }
  return root.branch === undefined || root.branch === null || root.branch === "" ? root.name : `${root.name} (${root.branch})`;
};

export const emptyRootsText = (taskFolder: TaskFolderInfo | undefined): string =>
  taskFolder?.missing === true ? `The workspace ${taskFolder.name} is missing.` : "This project has no folder to show.";
