import { builtinTools } from "@agent-harness/agent";
import { BuiltinTool, aiToolListEverything, WorkspaceAccess } from "@agent-harness/agent";
import { ProjectKind, ProjectRepoKind } from "@agent-harness/core";
import { projectNote } from "../../packages/host/src/ProjectBinding";
import { foldersNote } from "../../packages/host/src/Workspace";

/** Stable synthetic inputs for the benchmark and evidence hashes; no folder or session is opened. */
export async function permissionWordingTexts(): Promise<Record<string, string>> {
  const runtime = builtinTools("/work/project", {
    tools: [BuiltinTool.WriteFile, BuiltinTool.EditFile, BuiltinTool.Bash],
    shell: { kind: "bash", executable: "bash", os: "Linux" },
  });
  try {
    const descriptions = new Map((await runtime.tools(aiToolListEverything())).map((spec) => [spec.tool.name, spec.tool.description]));
    const folders = [{ path: "/work/linked", access: WorkspaceAccess.Ask }, { path: "/work/allowed", access: WorkspaceAccess.Full }];
    return {
      bash_description: descriptions.get(BuiltinTool.Bash)!,
      write_file_description: descriptions.get(BuiltinTool.WriteFile)!,
      edit_file_description: descriptions.get(BuiltinTool.EditFile)!,
      note_project: projectNote({
        projectId: "fixture-project", name: "Fixture", kind: ProjectKind.Folder, folder: "/work/project", workspace: null,
        repos: [{ name: "linked", path: "/work/linked", kind: ProjectRepoKind.Folder, branch: null, remotes: [], access: WorkspaceAccess.Ask }],
      }).text,
      note_folders: JSON.stringify([foldersNote(folders).text, foldersNote(folders, "bash").text, foldersNote([]).text]),
    };
  } finally {
    await runtime.aclose();
  }
}
