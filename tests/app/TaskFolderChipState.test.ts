import { describe, expect, test } from "bun:test";

import { COMPACT_BELOW, LABEL_HIDDEN, LabelTier } from "@agent-harness/app/features/chat/ComposerCompact";
import {
  INITIAL_TASK_FOLDER_PICK,
  MISSING_LABEL,
  PROJECT_ROOT_LABEL,
  READ_ONLY_LABEL,
  TASK_FOLDER_CHIP_SIZE,
  TASK_FOLDER_LABEL_TIER,
  TaskFolderChipAction,
  TaskFolderChipKind,
  TaskFolderPickEventKind,
  reduceTaskFolderPick,
  taskFolderChipActions,
  taskFolderChipView,
  taskFolderIconTone,
  type TaskFolderChipInput,
  type TaskFolderPickEvent,
} from "@agent-harness/app/features/chat/TaskFolderChipState";
import { TaskFolderPhase } from "@agent-harness/protocol/TaskFolderPhase";

const project = { id: "p1", name: "Shop" };
const folders = [
  { name: "feat-a", phase: TaskFolderPhase.Ready },
  { name: "gone", phase: TaskFolderPhase.Missing },
];
const base: TaskFolderChipInput = { sessionId: "s1", project, workspace: null, writer: null, folders };

describe("the task folder chip kind", () => {
  test.each<[string, Partial<TaskFolderChipInput>, TaskFolderChipKind | null, string | null]>([
    ["no project", { project: null }, null, null],
    ["no project on the landing", { project: null, sessionId: null }, null, null],
    ["started, no folder", {}, TaskFolderChipKind.ProjectRoot, PROJECT_ROOT_LABEL],
    ["started, ready folder", { workspace: "feat-a" }, TaskFolderChipKind.Folder, "feat-a"],
    ["started, this session writes", { workspace: "feat-a", writer: "s1" }, TaskFolderChipKind.Folder, "feat-a"],
    ["started, another session writes", { workspace: "feat-a", writer: "s2" }, TaskFolderChipKind.ReadOnly, READ_ONLY_LABEL],
    ["started, folder phase missing", { workspace: "gone" }, TaskFolderChipKind.Missing, MISSING_LABEL],
    ["started, folder not in the list", { workspace: "other" }, TaskFolderChipKind.Missing, MISSING_LABEL],
    ["missing wins over read-only", { workspace: "gone", writer: "s2" }, TaskFolderChipKind.Missing, MISSING_LABEL],
    ["new session, nothing picked", { sessionId: null }, TaskFolderChipKind.Draft, PROJECT_ROOT_LABEL],
    ["new session, picked", { sessionId: null, workspace: "feat-a" }, TaskFolderChipKind.DraftPicked, "feat-a"],
    ["new session, stale pick", { sessionId: null, workspace: "other" }, TaskFolderChipKind.Draft, PROJECT_ROOT_LABEL],
    ["new session, missing pick", { sessionId: null, workspace: "gone" }, TaskFolderChipKind.Draft, PROJECT_ROOT_LABEL],
  ])("%s", (_name, patch, kind, label) => {
    const view = taskFolderChipView({ ...base, ...patch });
    expect(view?.kind ?? null).toBe(kind);
    expect(view?.label ?? null).toBe(label);
    if (view) {
      expect(view.tip.length).toBeGreaterThan(0);
      expect(view.ariaLabel).toContain(view.tip);
      expect(view.actions).toEqual(taskFolderChipActions(view.kind));
    }
  });
});

describe("the task folder chip actions", () => {
  test.each<[TaskFolderChipKind, TaskFolderChipAction[]]>([
    [TaskFolderChipKind.ProjectRoot, []],
    [TaskFolderChipKind.Folder, [TaskFolderChipAction.Unbind]],
    [TaskFolderChipKind.ReadOnly, [TaskFolderChipAction.Unbind]],
    [TaskFolderChipKind.Missing, [TaskFolderChipAction.Recreate, TaskFolderChipAction.Unbind]],
    [TaskFolderChipKind.Draft, [TaskFolderChipAction.Pick]],
    [TaskFolderChipKind.DraftPicked, [TaskFolderChipAction.Pick]],
  ])("%s", (kind, actions) => {
    expect(taskFolderChipActions(kind)).toEqual(actions);
  });

  test("only a session that has not started can pick", () => {
    const started = Object.values(TaskFolderChipKind).filter((kind) => kind !== TaskFolderChipKind.Draft && kind !== TaskFolderChipKind.DraftPicked);
    for (const kind of started) expect(taskFolderChipActions(kind)).not.toContain(TaskFolderChipAction.Pick);
  });
});

describe("the task folder pick reducer", () => {
  const { Pick, ProjectChanged, FoldersChanged, Started } = TaskFolderPickEventKind;
  test.each<[string, string | null, TaskFolderPickEvent, string | null]>([
    ["pick a folder", null, { kind: Pick, name: "feat-a" }, "feat-a"],
    ["pick another", "feat-a", { kind: Pick, name: "feat-b" }, "feat-b"],
    ["clear the pick", "feat-a", { kind: Pick, name: null }, null],
    ["project change clears", "feat-a", { kind: ProjectChanged }, null],
    ["stale pick falls back", "feat-a", { kind: FoldersChanged, names: ["feat-b"] }, null],
    ["pick still listed stays", "feat-a", { kind: FoldersChanged, names: ["feat-a"] }, "feat-a"],
    ["no pick stays none", null, { kind: FoldersChanged, names: [] }, null],
    ["started clears", "feat-a", { kind: Started }, null],
  ])("%s", (_name, from, event, to) => {
    expect(reduceTaskFolderPick({ pick: from }, event).pick).toBe(to);
  });

  test("an unchanged state keeps its identity", () => {
    expect(reduceTaskFolderPick(INITIAL_TASK_FOLDER_PICK, { kind: ProjectChanged })).toBe(INITIAL_TASK_FOLDER_PICK);
  });
});

describe("the compact label rule", () => {
  test("the chip uses the tertiary tier and its hidden class", () => {
    expect(TASK_FOLDER_LABEL_TIER).toBe(LabelTier.Tertiary);
    expect(LABEL_HIDDEN[TASK_FOLDER_LABEL_TIER]).toBe("@max-[52rem]/chat:hidden");
  });

  test("the chip is never hidden or narrowed past its icon, so a warning stays in view", () => {
    expect(TASK_FOLDER_CHIP_SIZE).not.toContain("hidden");
    expect(TASK_FOLDER_CHIP_SIZE).not.toContain("20rem");
  });

  test.each([
    [TaskFolderChipKind.Missing, "text-destructive"],
    [TaskFolderChipKind.ReadOnly, "text-amber-600 dark:text-amber-400"],
    [TaskFolderChipKind.Folder, ""],
    [TaskFolderChipKind.ProjectRoot, ""],
  ])("the icon of the %s chip has the tone %p", (kind, tone) => {
    expect(taskFolderIconTone(kind)).toBe(tone);
  });

  test("the thresholds are unchanged", () => {
    expect(COMPACT_BELOW[LabelTier.Tertiary]).toBe("52rem");
    expect(COMPACT_BELOW[LabelTier.Secondary]).toBe("44rem");
    expect(COMPACT_BELOW[LabelTier.Primary]).toBe("32rem");
  });
});
