
export type PickerSession = { readonly id: string; readonly title: string | null };

export type PickerGroupsInput<C extends PickerSession> = {
  readonly currentId: string;
  readonly parent: PickerSession | null;
  readonly children: readonly C[];
};

export type PickerGroupsResult<C extends PickerSession> = {
  readonly parent: PickerSession | null;
  readonly subAgents: readonly C[];
};

export function pickerGroups<C extends PickerSession>({ currentId, parent, children }: PickerGroupsInput<C>): PickerGroupsResult<C> {
  return { parent: parent !== null && parent.id !== currentId ? parent : null, subAgents: children.filter((child) => child.id !== parent?.id) };
}
