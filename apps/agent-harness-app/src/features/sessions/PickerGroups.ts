// What the chat header's session picker adds to the scoped list when the open session is part of a delegation tree: the Parent item and the
// "Sub-agents" group. A sub-agent lists its siblings (the children of its parent); a root chat lists its own children and has no Parent item.

export type PickerSession = { readonly id: string; readonly title: string | null };

export type PickerGroupsInput<C extends PickerSession> = {
  readonly currentId: string;
  /** The open session's parent, null for a root chat and when the parent is gone. */
  readonly parent: PickerSession | null;
  /** The children to list: the parent's when the open session has one, its own otherwise. */
  readonly children: readonly C[];
};

export type PickerGroupsResult<C extends PickerSession> = {
  readonly parent: PickerSession | null;
  readonly subAgents: readonly C[];
};

export function pickerGroups<C extends PickerSession>({ currentId, parent, children }: PickerGroupsInput<C>): PickerGroupsResult<C> {
  return { parent: parent !== null && parent.id !== currentId ? parent : null, subAgents: children.filter((child) => child.id !== parent?.id) };
}
