import { expect, test } from "bun:test";

import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import { TASK_FOLDER_ERROR_REASONS } from "@agent-harness/protocol/TaskFolderErrorReason";
import { TASK_FOLDER_REASON_MESSAGES, workspaceErrorMessage } from "@agent-harness/app/features/workspaces/WorkspaceMessages";

test.each(TASK_FOLDER_ERROR_REASONS.map((reason) => [reason]))("reason %s has a message", (reason) => {
  expect(TASK_FOLDER_REASON_MESSAGES[reason].length).toBeGreaterThan(0);
});

const table: [string, string | undefined, string, string][] = [
  ["a mapped code uses the table", AiErrorCode.WorktreeInUse, "host text", TASK_FOLDER_REASON_MESSAGES.in_use],
  ["at risk is a dirty folder", AiErrorCode.WorktreeAtRisk, "host text", TASK_FOLDER_REASON_MESSAGES.dirty],
  ["a bad name keeps the host message", AiErrorCode.WorkspaceNameInvalid, "bad name", "bad name"],
  ["an unknown code keeps the host message", "other", "host text", "host text"],
  ["no code keeps the message", undefined, "plain", "plain"],
];

test.each(table)("%s", (_name, code, message, expected) => {
  expect(workspaceErrorMessage({ code, message })).toBe(expected);
});

test("name taken says the folder exists", () => {
  expect(TASK_FOLDER_REASON_MESSAGES.name_taken).toBe("A task folder with this name exists");
});
