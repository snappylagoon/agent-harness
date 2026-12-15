// The pure part of the composer modals (`ComposerModals.tsx`): the title and the line under it, for the scope the modal is opened in.

export type ModalText = { readonly title: string; readonly about: string };

export type ModalTexts = ModalText & {
  /** The title and line when it is opened to add (a form alone, not the list). */
  readonly adding?: ModalText;
  /** The same texts in a project, for a modal whose list follows the scope (the title and line above are the chat's). */
  readonly project?: ModalText & { readonly adding: ModalText };
};

/** The title and line of a modal for the scope it is opened in (`projectId` null: a chat) and whether it is the add form. */
export function modalText(entry: ModalTexts, projectId: string | null, adding: boolean): ModalText {
  const scoped = projectId !== null && entry.project !== undefined ? entry.project : entry;
  return adding && scoped.adding !== undefined ? scoped.adding : scoped;
}
