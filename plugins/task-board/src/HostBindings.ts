import type { TaskBoardHostBindings } from "@agent-harness/plugin-sdk";
export type { TaskBoardHostBindings } from "@agent-harness/plugin-sdk";

export const taskBoardBindingNames = [
  "ISSUE_READ", "ISSUE_REVIEW", "IssueLinkRole", "RunKind", "UI_CONTRACT",
  "IssueService", "defineUiModule", "childLabels", "assignmentBrief", "assignmentResultNotes",
  "linkedTurnOf", "reviewBrief", "runKindOf", "settleIssueFor", "settleOf",
  "startIssueFor", "startReviewFor", "reviewRequiredFor", "issueTools",
  "liveAccess", "liveTenant", "scrubPatterns", "registerRuntime",
] as const satisfies readonly (keyof TaskBoardHostBindings)[];

let bindings: Readonly<TaskBoardHostBindings> | undefined;

/** Validate atomically and capture values so caller mutation cannot replace them. */
export function configureTaskBoardBindings(next: Readonly<TaskBoardHostBindings>): void {
  const captured: Record<string, unknown> = Object.fromEntries(taskBoardBindingNames.map((name) => [name, next?.[name]]));
  for (const name of taskBoardBindingNames) {
    const value = captured[name];
    const valid = name === "ISSUE_READ" || name === "ISSUE_REVIEW" ? typeof value === "string" && value.length > 0
      : name === "UI_CONTRACT" ? Number.isInteger(value) && (value as number) >= 1
      : name === "IssueLinkRole" ? hasStrings(value, ["Origin", "Worker", "Reviewer"])
      : name === "RunKind" ? hasStrings(value, ["Review", "Work"])
      : typeof value === "function";
    if (!valid) throw new TypeError(`task-board: host binding '${name}' has an invalid shape`);
  }
  bindings = Object.freeze(captured) as unknown as Readonly<TaskBoardHostBindings>;
}

function hasStrings(value: unknown, keys: readonly string[]): boolean {
  return value !== null && typeof value === "object" && keys.every((key) => {
    const member = (value as Record<string, unknown>)[key];
    return typeof member === "string" && member.length > 0;
  });
}

export function getTaskBoardBindings(): Readonly<TaskBoardHostBindings> {
  if (bindings === undefined) throw new Error("task-board: configureTaskBoardBindings must be called by the host before using host helpers");
  return bindings;
}

export function liveAccess(...args: Parameters<TaskBoardHostBindings["liveAccess"]>): ReturnType<TaskBoardHostBindings["liveAccess"]> {
  return getTaskBoardBindings().liveAccess(...args);
}
export function liveTenant(...args: Parameters<TaskBoardHostBindings["liveTenant"]>): ReturnType<TaskBoardHostBindings["liveTenant"]> {
  return getTaskBoardBindings().liveTenant(...args);
}
export function reviewRequiredFor(...args: Parameters<TaskBoardHostBindings["reviewRequiredFor"]>): ReturnType<TaskBoardHostBindings["reviewRequiredFor"]> {
  return getTaskBoardBindings().reviewRequiredFor(...args);
}
export function issueTools(...args: Parameters<TaskBoardHostBindings["issueTools"]>): ReturnType<TaskBoardHostBindings["issueTools"]> {
  return getTaskBoardBindings().issueTools(...args);
}
export function scrubPatterns(...args: Parameters<TaskBoardHostBindings["scrubPatterns"]>): ReturnType<TaskBoardHostBindings["scrubPatterns"]> {
  return getTaskBoardBindings().scrubPatterns(...args);
}
export function registerRuntime(...args: Parameters<TaskBoardHostBindings["registerRuntime"]>): ReturnType<TaskBoardHostBindings["registerRuntime"]> {
  return getTaskBoardBindings().registerRuntime(...args);
}