
export const LineageOrigin = {
  Orchestrator: "orchestrator",
  Cli: "cli",
  Manual: "manual",
} as const;
export type LineageOrigin = (typeof LineageOrigin)[keyof typeof LineageOrigin];

export const LineageKind = {
  Project: "project",
  TaskFolder: "task_folder",
  Session: "session",
} as const;
export type LineageKind = (typeof LineageKind)[keyof typeof LineageKind];

export const LINEAGE_ORIGINS = Object.values(LineageOrigin) as [LineageOrigin, ...LineageOrigin[]];
export const LINEAGE_KINDS = Object.values(LineageKind) as [LineageKind, ...LineageKind[]];
