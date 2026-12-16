/**
 * Lineage of a task folder: who made it from what. These are the only homes of the wire strings of a lineage row
 * (the `origin` and the kinds of the parent and the child).
 */

/** How a lineage row came to be. */
export const LineageOrigin = {
  Orchestrator: "orchestrator",
  Cli: "cli",
  Manual: "manual",
} as const;
export type LineageOrigin = (typeof LineageOrigin)[keyof typeof LineageOrigin];

/** What a side of a lineage row is. */
export const LineageKind = {
  TaskFolder: "task_folder",
  Session: "session",
} as const;
export type LineageKind = (typeof LineageKind)[keyof typeof LineageKind];

export const LINEAGE_ORIGINS = Object.values(LineageOrigin) as [LineageOrigin, ...LineageOrigin[]];
export const LINEAGE_KINDS = Object.values(LineageKind) as [LineageKind, ...LineageKind[]];
