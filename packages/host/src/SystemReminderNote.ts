import { existsSync } from "node:fs";
import { join } from "node:path";

import type { AiTurnNote } from "@agent-harness/agent";

import { NoteName } from "./NoteName";
import type { SessionNoteContext } from "./Notes";

const NEEDS_QUOTE = /[:#\n\r"'`{}[\],&*?|<>=!%@\\]|^\s|\s$/;

function yamlScalar(value: string): string {
  return value === "" || NEEDS_QUOTE.test(value) ? JSON.stringify(value) : value;
}

export async function systemReminderNote(context: SessionNoteContext): Promise<AiTurnNote> {
  const lines: string[] = [];
  const sessionId = typeof context.session?.id === "string" && context.session.id !== "" ? context.session.id : null;
  if (sessionId !== null) {
    lines.push(`session_id: ${yamlScalar(sessionId)}`);
  }
  lines.push(`time: ${context.now().toISOString()}`);

  const project = context.project;
  if (project !== null) {
    if (project.workspace !== null && project.workspace !== "") {
      lines.push(`task_folder: ${yamlScalar(project.workspace)}`);
    }
    if (project.repos.length > 0) {
      const repoRows = await Promise.all(
        project.repos.map(async (repo) => {
          const worktree = project.workspace === null ? null : join(project.folder, repo.name);
          const activePath = worktree !== null && existsSync(worktree) ? worktree : repo.path;
          const live = await context.git.read(activePath).catch(() => null);
          const branch = live?.branch ?? repo.branch ?? "detached";
          return { name: repo.name, path: activePath, branch };
        }),
      );
      lines.push("repos:");
      for (const repo of repoRows) {
        lines.push(`  - name: ${yamlScalar(repo.name)}`);
        lines.push(`    path: ${yamlScalar(repo.path)}`);
        lines.push(`    branch: ${yamlScalar(repo.branch)}`);
      }
    }
  }

  const children = context.runningChildren === undefined ? [] : await context.runningChildren();
  if (children.length === 0) {
    lines.push("running_subagents: []");
  } else {
    lines.push("running_subagents:");
    for (const child of children) {
      lines.push(`  - session_id: ${yamlScalar(child.session_id)}`);
      lines.push(`    agent: ${yamlScalar(child.agent)}`);
      lines.push(`    state: ${yamlScalar(child.state)}`);
    }
  }

  return {
    name: NoteName.SystemReminder,
    text: context.redact(lines.join("\n")),
    idle: false,
    always: true,
  };
}
