
export interface SharedFolderItem {
  path: string;
  projects: readonly { id: string; name: string }[];
}

export const FolderPickerPhase = {
  Loading: "loading",
  Ready: "ready",
  Picked: "picked",
  Failed: "failed",
  Closed: "closed",
} as const;
export type FolderPickerPhase = (typeof FolderPickerPhase)[keyof typeof FolderPickerPhase];

export type FolderPickerState =
  | { phase: typeof FolderPickerPhase.Loading; requestId: string }
  | { phase: typeof FolderPickerPhase.Ready; items: readonly SharedFolderItem[] }
  | { phase: typeof FolderPickerPhase.Picked; items: readonly SharedFolderItem[]; path: string; error?: string }
  | { phase: typeof FolderPickerPhase.Failed; message: string }
  | { phase: typeof FolderPickerPhase.Closed };

export const FolderPickerEventKind = {
  ListOk: "list_ok",
  ListError: "list_error",
  Pick: "pick",
  EditPath: "edit_path",
  AddOk: "add_ok",
  AddError: "add_error",
} as const;

export type FolderPickerEvent =
  | { kind: typeof FolderPickerEventKind.ListOk; items: readonly SharedFolderItem[]; requestId: string }
  | { kind: typeof FolderPickerEventKind.ListError; message: string; requestId: string }
  | { kind: typeof FolderPickerEventKind.Pick; path: string }
  | { kind: typeof FolderPickerEventKind.EditPath; path: string }
  | { kind: typeof FolderPickerEventKind.AddOk }
  | { kind: typeof FolderPickerEventKind.AddError; message: string };

export const initialPickerState = (requestId: string): FolderPickerState => ({ phase: FolderPickerPhase.Loading, requestId });

export function folderPickerReducer(state: FolderPickerState, event: FolderPickerEvent): FolderPickerState {
  switch (event.kind) {
    case FolderPickerEventKind.ListOk:
      return state.phase === FolderPickerPhase.Loading && state.requestId === event.requestId ? { phase: FolderPickerPhase.Ready, items: event.items } : state;
    case FolderPickerEventKind.ListError:
      return state.phase === FolderPickerPhase.Loading && state.requestId === event.requestId ? { phase: FolderPickerPhase.Failed, message: event.message } : state;
    case FolderPickerEventKind.Pick:
      return state.phase === FolderPickerPhase.Ready || state.phase === FolderPickerPhase.Picked ? { phase: FolderPickerPhase.Picked, items: state.items, path: event.path } : state;
    case FolderPickerEventKind.EditPath:
      return state.phase === FolderPickerPhase.Picked && event.path !== state.path ? { phase: FolderPickerPhase.Ready, items: state.items } : state;
    case FolderPickerEventKind.AddOk:
      return state.phase === FolderPickerPhase.Picked ? { phase: FolderPickerPhase.Closed } : state;
    case FolderPickerEventKind.AddError:
      return state.phase === FolderPickerPhase.Picked ? { ...state, error: event.message } : state;
  }
}

export const pickerItems = (state: FolderPickerState): readonly SharedFolderItem[] =>
  state.phase === FolderPickerPhase.Ready || state.phase === FolderPickerPhase.Picked ? state.items : [];

export const showPickerList = (state: FolderPickerState): boolean => pickerItems(state).length > 0;

export const folderBaseName = (path: string): string => path.split(/[\\/]/).filter((part) => part !== "").at(-1) ?? path;

export function filterSharedFolders(items: readonly SharedFolderItem[], search: string): readonly SharedFolderItem[] {
  const needle = search.trim().toLowerCase();
  if (needle === "") {
    return items;
  }
  return items.filter((item) => item.path.toLowerCase().includes(needle) || item.projects.some((project) => project.name.toLowerCase().includes(needle)));
}
