import { z } from "zod";

import { defineMethod, methodsOf } from "../Method";
import { Scope } from "../Scopes";
import { HARNESS_PREFIX } from "../wire/Prefixes";
import { page } from "../wire/Pagination";

const str = z.string();

/** A folder given to the model's file tools besides each session's own, and what the model may do there. */
export const WorkspaceFolderView = z.object({
  path: str.meta({ description: "The absolute path on the machine the engine runs on, links followed" }),
  access: z.enum(["ask", "full"]).meta({ description: "`ask`: a write or an edit asks first, as in the session's own folder. `full`: a write or an edit there runs without asking" }),
});

/** The project a folder is in (docs/PROJECTS.md): `coding` when it holds git, `folder` otherwise. */
export const WorkspaceFolderProject = z.object({
  id: str.meta({ description: "The project's id" }),
  kind: z.enum(["coding", "folder"]).meta({ description: "`coding`: the folder holds git. `folder`: it does not" }),
});

/** A folder with the project it is in, when it is in one. */
export const WorkspaceFolderWithProject = WorkspaceFolderView.extend({
  project: WorkspaceFolderProject.optional().meta({ description: "The project made for the folder on add, or the one it was already in; absent when it is in none (a folder added before projects, or a project that could not be made)" }),
});

export const workspace =methodsOf([
  defineMethod({
    method: "workspace.folders.list",
    transport: "rest",
    rest: { verb: "GET", route: `${HARNESS_PREFIX}/workspace/folders`, status: 200 },
    summary: "The folders given to the model's file tools besides each session's own (the same for every session)",
    params: z.strictObject({}),
    result: page(WorkspaceFolderWithProject),
    errors: ["workspace_folders_not_configured"],
    scope: Scope.SessionsRead,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
  defineMethod({
    method: "workspace.folders.add",
    transport: "rest",
    rest: { verb: "POST", route: `${HARNESS_PREFIX}/workspace/folders`, status: 200 },
    summary: "Give the file tools a folder (or change the access of one already given) and make its project (`coding` when it holds git, else `folder`; kept when it is already in one). Reads there run unasked and secret paths stay unreadable; `full` access is an operator's",
    params: z.strictObject({
      path: str.meta({ description: "An absolute path to a folder that exists on the machine the engine runs on" }),
      access: z.enum(["ask", "full"]).default("ask"),
    }),
    result: WorkspaceFolderWithProject,
    errors: ["workspace_folders_not_configured", "workspace_folder_invalid", "workspace_folder_forbidden"],
    scope: Scope.SessionsWrite,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
  defineMethod({
    method: "workspace.folders.remove",
    transport: "rest",
    rest: { verb: "DELETE", route: `${HARNESS_PREFIX}/workspace/folders`, status: 200 },
    summary: "Take a folder away from the file tools: the next call cannot reach it. Its project stays",
    params: z.strictObject({ path: str.meta({ description: "The path as listed" }) }),
    result: z.object({}),
    errors: ["workspace_folders_not_configured", "workspace_folder_not_found"],
    scope: Scope.SessionsWrite,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
]);
