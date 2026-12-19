import type { Context } from "@agent-harness/kernel";
import { ISSUE_READ, ISSUE_REVIEW, ISSUE_WRITE } from "@agent-harness/core";

export const TASK_BOARD_SKILL_ID = "task-board-workflow";

const TASK_BOARD_SKILL_BODY = [
  "# Task Board Workflow",
  "",
  `Use \`${ISSUE_READ}\` to inspect the project or session task board, \`${ISSUE_WRITE}\` to create, update, or comment on tasks, and \`${ISSUE_REVIEW}\` when acting as a reviewer on an \`in_review\` task.`,
  "",
  "## Lifecycle",
  "- **Orchestrator**: In projects, create a task with `issue_write` (`op: create`) before delegating work, pass its `issue` number to the delegate, and close it only after a reviewer confirms the work (or when no review is required).",
  "- **Worker / Builder**: Move the assigned task to `in_progress` when starting and to `in_review` with a concise result comment when done. Never close it directly.",
  "- **Reviewer**: Inspect the origin turn and worker session, verify the work against the task, and call `issue_review` once with `complete` or `incomplete` and your findings.",
].join("\n");

/** Registers Task Board's internal workflow skill for the life of `ctx`; returns its unregister callback. */
export function registerTaskBoardSkills(ctx: Context): () => void {
  return ctx.skills.register(
    TASK_BOARD_SKILL_ID,
    {
      description: "How to track, delegate, update, and review tasks on the project Task Board.",
      userInvocable: false,
      allowedTools: [ISSUE_READ, ISSUE_WRITE, ISSUE_REVIEW],
      render: () => TASK_BOARD_SKILL_BODY,
      invoke: () => TASK_BOARD_SKILL_BODY,
    },
    ctx,
  );
}
