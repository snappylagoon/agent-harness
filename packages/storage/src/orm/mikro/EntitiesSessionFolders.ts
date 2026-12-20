
import type { EntitySchema } from "@mikro-orm/core";

import { newSessionFolder, newSessionFolderPrefs } from "@agent-harness/sessions";
import { type RecordEntity, epoch, flag, integer, table, text, uniqueIndex } from "./Columns";

export const SessionFolderEntity: EntitySchema<any> = table(
  "SessionFolder",
  "session_folders",
  {
    sessionId: text("session_id", { primary: true }),
    pathKey: text("path_key", { primary: true }),
    path: text("path"),
    access: text("access"),
    position: integer("position"),
    createdAt: epoch("created_at", { nullable: false }),
  },
  { uniques: [uniqueIndex("ux_session_folders_session_path", ["sessionId", "pathKey"])] },
);

export const SessionFolderPrefsEntity: EntitySchema<any> = table("SessionFolderPrefs", "session_folder_prefs", {
  sessionId: text("session_id", { primary: true }),
  projectFoldersEnabled: flag("project_folders_enabled"),
  seededAt: epoch("seeded_at"),
});

export const SESSION_FOLDERS_ENTITIES: readonly EntitySchema<any>[] = [SessionFolderEntity, SessionFolderPrefsEntity];

export const SESSION_FOLDERS_ENTITY_OF_RECORD: Readonly<Record<string, RecordEntity>> = {
  SessionFolder: { entity: SessionFolderEntity, fields: Object.keys(newSessionFolder({ sessionId: "s", path: "/p", access: "read" })) },
  SessionFolderPrefs: { entity: SessionFolderPrefsEntity, fields: Object.keys(newSessionFolderPrefs({ sessionId: "s" })) },
};
