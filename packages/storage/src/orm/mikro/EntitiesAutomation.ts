import type { EntitySchema } from "@mikro-orm/core";
import { newAutomationScript } from "@agent-harness/sessions";
import { type RecordEntity, epoch, integer, json, reference, table, text } from "./Columns";
import { SessionEntity } from "./EntitiesCore";

export const AutomationScriptEntity: EntitySchema<any> = table("AutomationScript", "automation_scripts", {
  id: text("id", { primary: true }), tenant: text("tenant"), sessionId: reference(() => SessionEntity, "session_id"),
  name: text("name"), revision: integer("revision"), sourceSha256: text("source_sha256"), manifest: json("manifest"),
  state: text("state"), createdAt: epoch("created_at", { nullable: false }), updatedAt: epoch("updated_at", { nullable: false }),
}, { indexes: [{ name: "ix_automation_scripts_session", properties: ["sessionId", "state", "id"] }] });
export const AUTOMATION_ENTITIES: readonly EntitySchema<any>[] = [AutomationScriptEntity];
export const AUTOMATION_ENTITY_OF_RECORD: Readonly<Record<string, RecordEntity>> = {
  AutomationScript: { entity: AutomationScriptEntity, fields: Object.keys(newAutomationScript({ tenant: "default", sessionId: "s", name: "n", sourceSha256: "h", manifest: { apiVersion: 1, language: "typescript" }, createdAt: new Date(0), updatedAt: new Date(0) })) },
};
