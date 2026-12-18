import { z } from "zod";

import { defineMethod, methodsOf } from "../Method";
import { Scope } from "../Scopes";
import { HARNESS_PREFIX } from "../wire/Prefixes";
import { Id } from "../wire/Primitives";

const sessionId = Id;
const access = z.enum(["ask", "full"]);
const scope = z.enum(["chat", "global"]).default("chat").meta({ description: "`chat`: the change touches this chat's list only. `global`: it also (add) or only (remove, set_access) touches the library every chat starts from" });
const path = z.string().meta({ description: "An absolute path to a folder, as listed" });
const FOLDERS = `${HARNESS_PREFIX}/sessions/{session_id}/folders`;
const errors = ["session_not_found", "workspace_folder_invalid", "workspace_folder_forbidden", "workspace_folder_not_found"];

/** One row of a chat's folder list. `origin` is `global` when the path is also in the library, else `chat`. */
export const SessionFolderView = z.object({
  path: z.string().meta({ description: "The absolute path on the machine the engine runs on" }),
  access: access.meta({ description: "`ask`: a write asks first. `full`: a write runs without asking" }),
  origin: z.enum(["global", "chat"]).meta({ description: "`global` when the path is also in the library, else `chat`" }),
});

/** A chat's folder list with its project-folders flag. */
export const SessionFolderList = z.object({
  items: z.array(SessionFolderView),
  project_folders_enabled: z.boolean().meta({ description: "Whether the folders of the chat's project reach the file tools of this chat" }),
});

export const sessionFolders = methodsOf([
  defineMethod({
    method: "session.folders.list",
    transport: "rest",
    rest: { verb: "GET", route: FOLDERS, status: 200 },
    summary: "The folders of one chat (first read copies the library once) and its project-folders flag",
    params: z.strictObject({ session_id: sessionId }),
    result: SessionFolderList,
    errors: ["session_not_found"],
    scope: Scope.SessionsRead,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
  defineMethod({
    method: "session.folders.add",
    transport: "rest",
    rest: { verb: "POST", route: FOLDERS, status: 200 },
    summary: "Add a folder to the chat's list (or change its access); with `scope` global it is also put in the library. `full` access is an operator's",
    params: z.strictObject({ session_id: sessionId, path, access: access.default("ask"), scope }),
    result: SessionFolderView,
    errors,
    scope: Scope.SessionsWrite,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
  defineMethod({
    method: "session.folders.remove",
    transport: "rest",
    rest: { verb: "DELETE", route: FOLDERS, status: 200 },
    summary: "Take a folder out of the chat's list; with `scope` global it leaves the library only (the chats keep their copies)",
    params: z.strictObject({ session_id: sessionId, path, scope }),
    result: z.object({}),
    errors,
    scope: Scope.SessionsWrite,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
  defineMethod({
    method: "session.folders.set_access",
    transport: "rest",
    rest: { verb: "PATCH", route: FOLDERS, status: 200 },
    summary: "Change the access of a folder in the chat's list, or in the library with `scope` global. `full` access is an operator's",
    params: z.strictObject({ session_id: sessionId, path, access, scope }),
    result: SessionFolderView,
    errors,
    scope: Scope.SessionsWrite,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
  defineMethod({
    method: "session.folders.set_project_folders",
    transport: "rest",
    rest: { verb: "PUT", route: `${FOLDERS}/project`, status: 200 },
    summary: "Turn on or off the folders of the chat's project for the file tools of this chat",
    params: z.strictObject({ session_id: sessionId, enabled: z.boolean() }),
    result: z.object({ project_folders_enabled: z.boolean() }),
    errors: ["session_not_found"],
    scope: Scope.SessionsWrite,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
]);
