import type { LabelTargetKind } from "@agent-harness/core";
import type { Label, LabelAssignment, LabelScope } from "../records/Label";

export interface ILabelRepository {
  list(scope: LabelScope): Promise<readonly Label[]>;
  create(label: Label): Promise<void>;
  update(label: Label): Promise<void>;
  delete(scope: LabelScope, labelId: string): Promise<void>;
  listAssignments(scope: LabelScope, targetKind: LabelTargetKind): Promise<readonly LabelAssignment[]>;
  setAssignments(scope: LabelScope, targetKind: LabelTargetKind, targetId: string, labelIds: readonly string[]): Promise<void>;
}
