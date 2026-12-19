import { ISSUE_READ, ISSUE_REVIEW, ISSUE_WRITE } from "@agent-harness/core";
import type { Context } from "@agent-harness/kernel";

/**
 * Registers Task Board's scoped agent instructions and optional tool grants for shipped agents.
 * Withdrawn automatically on plugin disposal or `Draining` so disabling Task Board leaves no
 * agent instructed to call missing issue tools.
 */
export function registerTaskBoardAgentExtensions(ctx: Context): () => void {
  const extensions = ctx.root.get("agentExtensions");
  if (extensions === undefined) {
    return () => undefined;
  }
  const disposers = [
    extensions.register(
      "task-board:orchestrator",
      {
        agents: ["orchestrator"],
        tools: [ISSUE_READ, ISSUE_WRITE],
        instructions:
          "In projects, issue_write (create) before delegation and include the issue number in each delegate brief; maintain via issue_write/issue_read. Without a project, delegate without an issue. Close only after reviewer confirms a verified change or demonstrated existing fix, including visual proof for UI changes; otherwise report blocked/unverified.",
      },
      ctx,
    ),
    extensions.register(
      "task-board:builder",
      {
        agents: ["builder"],
        tools: [ISSUE_READ, ISSUE_WRITE],
        instructions:
          "Your brief names an issue: move it to in_progress with issue_write (op update) when you start, and to in_review when you are done, with a comment of the result (issue_write, op comment). Never close it: the orchestrator does.",
      },
      ctx,
    ),
    extensions.register(
      "task-board:core-builder",
      {
        agents: ["core-builder"],
        tools: [ISSUE_WRITE],
        instructions:
          "Your brief names an issue: move it to in_progress with issue_write (op update) when you start, and to in_review when you are done, with a comment of the result (issue_write, op comment). Never close it.",
      },
      ctx,
    ),
    extensions.register(
      "task-board:reviewer",
      {
        agents: ["reviewer"],
        tools: [ISSUE_READ, ISSUE_REVIEW],
        instructions:
          "Your brief names the issue, the origin turn and the worker session. Read both turns with agent_session and check the work against the task. Then call issue_review exactly once with the number, a result (complete or incomplete) and your findings in text. Change the issue in no other way.",
      },
      ctx,
    ),
  ];
  return () => {
    for (const dispose of disposers) {
      dispose();
    }
  };
}
