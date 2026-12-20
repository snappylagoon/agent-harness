
export type ModalText = { readonly title: string; readonly about: string };

export type ModalTexts = ModalText & {
  readonly adding?: ModalText;
  readonly project?: ModalText & { readonly adding: ModalText };
};

export function modalText(entry: ModalTexts, projectId: string | null, adding: boolean): ModalText {
  const scoped = projectId !== null && entry.project !== undefined ? entry.project : entry;
  return adding && scoped.adding !== undefined ? scoped.adding : scoped;
}
