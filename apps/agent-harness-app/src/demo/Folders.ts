import { fail } from "@agent-harness/client-sdk/testing";
import type { Script } from "@agent-harness/client-sdk/testing";

import type { DemoContext } from "./Context";
import type { DemoProjects } from "./Projects";

// The folders given to the file tools in the demo world (docs/PLUGINS.md, "Folders you add"): a list in memory, with the host's refusals (a path that is not
// absolute, a whole drive, a folder of keys, `full` access for a caller who is not an operator) and nothing behind it: no folder is looked at. Adding a folder also
// makes its project (`coding` for a name the demo takes for git, else `folder`), as the host does.

type Access = "ask" | "full";
type Folder = { path: string; access: Access };

const ABSOLUTE = /^([A-Za-z]:[\\/]|\/|\\\\)/;
const DRIVE_ROOT = /^([A-Za-z]:[\\/]?|\/)$/;
const SECRET = /(^|[\\/])\.(ssh|aws|gnupg|kube|docker|git)([\\/]|$)/i;

const withProject = (project: { id: string; kind: "coding" | "folder" } | undefined) => (project === undefined ? {} : { project });

export function createFolders(context: DemoContext, projects: DemoProjects): Script {
  const folders: Folder[] = [{ path: String.raw`C:\Demo\Projects\agent-harness`, access: "ask" }];
  const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();
  return {
    "workspace.folders.list": () => ({ items: folders.map((folder) => ({ ...folder, ...withProject(projects.projectOf(folder.path)) })), nextCursor: null }),
    "workspace.folders.add": (params) => {
      const { path, access } = params as { path: string; access?: Access };
      const wanted: Access = access ?? "ask";
      if (!ABSOLUTE.test(path)) {
        throw fail("workspace_folder_invalid", `'${path}' is not an absolute path`);
      }
      if (DRIVE_ROOT.test(path)) {
        throw fail("workspace_folder_invalid", `'${path}' is a whole drive: give a folder in it`);
      }
      if (SECRET.test(path)) {
        throw fail("workspace_folder_invalid", `'${path}' holds keys or credentials by its name and is never given to the tools`);
      }
      const existing = folders.find((folder) => same(folder.path, path));
      if (wanted === "full" && existing?.access !== "full" && !context.operator) {
        throw fail("workspace_folder_forbidden", "only an operator may let the file tools write in a folder without asking: add it with ask access");
      }
      if (existing === undefined) {
        folders.push({ path, access: wanted });
      } else {
        existing.access = wanted;
      }
      return { path, access: wanted, ...withProject(projects.ensure(path)) };
    },
    "workspace.folders.remove": (params) => {
      const { path } = params as { path: string };
      const at = folders.findIndex((folder) => same(folder.path, path));
      if (at < 0) {
        throw fail("workspace_folder_not_found", `'${path}' is not one of the folders given to the file tools`);
      }
      folders.splice(at, 1);
      return {};
    },
  };
}
