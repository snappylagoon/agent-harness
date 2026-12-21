import type { LabelTargetKind } from "@agent-harness/core";

// Empty projectId denotes personal scope; empty ownerId denotes project scope.
export type LabelScope = { tenant: string; projectId: string; ownerId: string };
export type LabelCategory = LabelScope & { id: string; name: string };
export type Label = LabelScope & { id: string; name: string; color: string | null; categoryId: string | null };
export type LabelAssignment = LabelScope & { targetKind: LabelTargetKind; targetId: string; labelId: string };
