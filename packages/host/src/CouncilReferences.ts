import { BuiltinTool, FileReadOp, WorkspaceAccess, builtinTools } from "@agent-harness/agent";
import type { AiToolInvocation } from "@agent-harness/agent";
import { ContextReferenceKind, newId } from "@agent-harness/core";
import type { AiCaller } from "@agent-harness/core";
import { COUNCIL_CONTEXT_LIMIT } from "@agent-harness/plugin-council";
import type { CouncilReference } from "@agent-harness/plugin-council";
import { expandSkillMentions, SkillExpansionKind } from "@agent-harness/sessions";
import type { SessionEnv } from "@agent-harness/sessions/services";

import type { IHost } from "./Host";
import { rootsOf } from "./methods/FilesTree";

export function councilSkills(env: SessionEnv, sessionId: string, ids: readonly string[], scan = ""): string {
  const { commands } = env;
  if (ids.length === 0 || commands === null) return "";
  const selected = new Set(ids);
  const skills = expandSkillMentions(scan, (name, args) => selected.has(name) ? commands.skillBody(name, { sessionId, arguments: args }) : null, ids);
  return skills.kind === SkillExpansionKind.Unchanged ? "" : skills.appendix;
}

export async function councilFiles(host: IHost, scope: { readonly sessionId: string; readonly caller: AiCaller }, references: readonly CouncilReference[], limit: number): Promise<string> {
  const files = references.filter((one) => one.kind === ContextReferenceKind.File || one.kind === ContextReferenceKind.Folder);
  if (files.length === 0 || limit <= 0) return "";
  const [workspace, ...granted] = await rootsOf(host, scope);
  if (workspace === undefined) return "\n\n[No workspace available for selected files and folders]".slice(0, limit);
  const runtime = builtinTools(workspace.path, {
    tools: [BuiltinTool.FileRead], maxChars: COUNCIL_CONTEXT_LIMIT,
    folders: () => granted.map(({ path }) => ({ path, access: WorkspaceAccess.Ask })),
  });
  let contents = "";
  try {
    for (const reference of files) {
      const label = `\n\n[${reference.kind}: ${reference.id}]\n`;
      const remaining = limit - contents.length - label.length;
      if (remaining <= 0) break;
      const input: AiToolInvocation["input"] = reference.kind === ContextReferenceKind.File
        ? { op: FileReadOp.Read, path: reference.id, max_characters: remaining }
        : { op: FileReadOp.List, path: reference.id, limit: 32 };
      const outcome = await runtime.invoke({
        callId: newId(), tool: BuiltinTool.FileRead, input, enabled: { names: new Set([BuiltinTool.FileRead]), every: false },
        deadline: null, caller: scope.caller,
      });
      contents += label + (outcome.kind === "completed" ? outcome.output : "(Unavailable in the Council workspace)").slice(0, remaining);
    }
    return contents;
  } finally {
    await runtime.aclose();
  }
}
