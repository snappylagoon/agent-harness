
export type PickerSession = { readonly id: string; readonly title: string | null };

export type PickerGroupsInput<C extends PickerSession, P extends PickerSession> = {
  readonly currentId: string;
  readonly parent: P | null;
  readonly children: readonly C[];
};

export type PickerGroupsResult<C extends PickerSession, P extends PickerSession> = {
  readonly parent: P | null;
  readonly subAgents: readonly C[];
};

export function pickerGroups<C extends PickerSession, P extends PickerSession>({ currentId, parent, children }: PickerGroupsInput<C, P>): PickerGroupsResult<C, P> {
  return { parent: parent !== null && parent.id !== currentId ? parent : null, subAgents: children.filter((child) => child.id !== parent?.id) };
}
