/** The edit of one skill's SKILL.md: view, editing, saving, failed. One reducer owns every transition. */
export const SkillEditState = { Viewing: "viewing", Editing: "editing", Saving: "saving", Failed: "failed" } as const;

export type SkillEdit =
  | { readonly state: typeof SkillEditState.Viewing }
  | { readonly state: typeof SkillEditState.Editing; readonly draft: string }
  | { readonly state: typeof SkillEditState.Saving; readonly draft: string }
  | { readonly state: typeof SkillEditState.Failed; readonly draft: string; readonly message: string };

export const SkillEditEventKind = { Edit: "edit", Change: "change", Save: "save", Saved: "saved", Rejected: "rejected", Cancel: "cancel" } as const;

export type SkillEditEvent =
  | { readonly kind: typeof SkillEditEventKind.Edit; readonly source: string }
  | { readonly kind: typeof SkillEditEventKind.Change; readonly draft: string }
  | { readonly kind: typeof SkillEditEventKind.Save }
  | { readonly kind: typeof SkillEditEventKind.Saved }
  | { readonly kind: typeof SkillEditEventKind.Rejected; readonly message: string }
  | { readonly kind: typeof SkillEditEventKind.Cancel };

export const VIEWING: SkillEdit = { state: SkillEditState.Viewing };

export function reduceSkillEdit(current: SkillEdit, event: SkillEditEvent): SkillEdit {
  switch (event.kind) {
    case SkillEditEventKind.Edit:
      return current.state === SkillEditState.Viewing ? { state: SkillEditState.Editing, draft: event.source } : current;
    case SkillEditEventKind.Change:
      return current.state === SkillEditState.Editing || current.state === SkillEditState.Failed ? { state: SkillEditState.Editing, draft: event.draft } : current;
    case SkillEditEventKind.Save:
      return current.state === SkillEditState.Editing || current.state === SkillEditState.Failed ? { state: SkillEditState.Saving, draft: current.draft } : current;
    case SkillEditEventKind.Saved:
      return current.state === SkillEditState.Saving ? VIEWING : current;
    case SkillEditEventKind.Rejected:
      return current.state === SkillEditState.Saving ? { state: SkillEditState.Failed, draft: current.draft, message: event.message } : current;
    case SkillEditEventKind.Cancel:
      return current.state === SkillEditState.Saving ? current : VIEWING;
  }
}

/** Save is on only for a changed, non-empty, valid draft that is not already being written. */
export const canSaveSkill = (edit: SkillEdit, source: string, problems = 0): boolean =>
  (edit.state === SkillEditState.Editing || edit.state === SkillEditState.Failed) && edit.draft.trim() !== "" && edit.draft !== source && problems === 0;
