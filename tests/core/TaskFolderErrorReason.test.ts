import { describe, expect, test } from "bun:test";

import { TaskFolderErrorReason } from "@agent-harness/protocol";
import { AiErrorCode, TASK_FOLDER_ERROR_REASON_BY_CODE, TASK_FOLDER_ERROR_REASONS, taskFolderReasonOf } from "@agent-harness/core";

describe("TaskFolderErrorReason", () => {
  test("values are unique snake_case", () => {
    expect(new Set(TASK_FOLDER_ERROR_REASONS).size).toBe(TASK_FOLDER_ERROR_REASONS.length);
    for (const reason of TASK_FOLDER_ERROR_REASONS) expect(reason).toMatch(/^[a-z]+(_[a-z]+)*$/);
  });

  test.each([
    [AiErrorCode.WorktreeDirty, TaskFolderErrorReason.Dirty],
    [AiErrorCode.WorktreeAtRisk, TaskFolderErrorReason.Dirty],
    [AiErrorCode.WorktreeUnmerged, TaskFolderErrorReason.Unmerged],
    [AiErrorCode.WorktreeInUse, TaskFolderErrorReason.InUse],
    [AiErrorCode.WorktreeHookRefused, TaskFolderErrorReason.HookRefused],
    [AiErrorCode.BaseMissing, TaskFolderErrorReason.BaseMissing],
    [AiErrorCode.PathTooLong, TaskFolderErrorReason.PathTooLong],
    [AiErrorCode.ProtectedPath, TaskFolderErrorReason.ProtectedPath],
    [AiErrorCode.TaskFolderWriterBusy, TaskFolderErrorReason.WriterBusy],
    [AiErrorCode.TaskFolderMissing, TaskFolderErrorReason.FolderMissing],
    [AiErrorCode.WorktreeNotFound, TaskFolderErrorReason.FolderMissing],
  ])("%s maps to %s", (code, reason) => {
    expect(taskFolderReasonOf(code)).toBe(reason);
  });

  test("a code with no reason maps to null", () => {
    expect(taskFolderReasonOf(AiErrorCode.WorkspaceNameInvalid)).toBeNull();
    expect(taskFolderReasonOf(undefined)).toBeNull();
  });

  test("every mapped key is an error code and every value is a reason", () => {
    const codes = new Set<string>(Object.values(AiErrorCode));
    for (const [code, reason] of Object.entries(TASK_FOLDER_ERROR_REASON_BY_CODE)) {
      expect(codes.has(code)).toBe(true);
      expect(TASK_FOLDER_ERROR_REASONS).toContain(reason);
    }
  });
});
