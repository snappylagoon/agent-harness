import type { EntitySchema } from "@mikro-orm/core";
import { newAutomationScript } from "@agent-harness/sessions";
import { type RecordEntity, epoch, integer, json, reference, table, text, uniqueIndex } from "./Columns";
import { SessionEntity } from "./EntitiesCore";

export const AutomationScriptEntity: EntitySchema<any> = table("AutomationScript", "automation_scripts", {
  id: text("id", { primary: true }), tenant: text("tenant"), sessionId: reference(() => SessionEntity, "session_id"),
  name: text("name"), revision: integer("revision"), sourceSha256: text("source_sha256"), manifest: json("manifest"),
  state: text("state"), createdAt: epoch("created_at", { nullable: false }), updatedAt: epoch("updated_at", { nullable: false }),
}, { indexes: [{ name: "ix_automation_scripts_session", properties: ["sessionId", "state", "id"] }] });
const executionIdentity = () => ({ id: text("id", { primary: true }), tenant: text("tenant"), sessionId: reference(() => SessionEntity, "session_id"), callerId: text("caller_id"), requestId: text("request_id"), revision: integer("revision"), phase: text("phase"), record: json("record") });
export const AutomationRunEntity = table("AutomationRunRecord", "automation_runs", { ...executionIdentity(), grantId: text("grant_id") }, { uniques: [uniqueIndex("ux_automation_runs_request", ["tenant", "sessionId", "callerId", "requestId"]), uniqueIndex("ux_automation_runs_grant", ["grantId"])], indexes: [{ name: "ix_automation_runs_phase", properties: ["phase", "id"] }, { name: "ix_automation_runs_session", properties: ["sessionId", "id"] }] });
export const AutomationGrantEntity = table("AutomationGrantRecord", "automation_grants", executionIdentity(), { uniques: [uniqueIndex("ux_automation_grants_request", ["tenant", "sessionId", "callerId", "requestId"])], indexes: [{ name: "ix_automation_grants_session", properties: ["sessionId", "id"] }] });
export const AutomationArtifactEntity = table("AutomationArtifactRecord", "automation_artifacts", {
  id: text("id", { primary: true }), tenant: text("tenant"), sessionId: reference(() => SessionEntity, "session_id"), runId: reference(() => AutomationRunEntity, "run_id"), sha256: text("sha256"), blobKey: text("blob_key"), record: json("record"),
}, { indexes: [{ name: "ix_automation_artifacts_run", properties: ["runId", "id"] }, { name: "ix_automation_artifacts_blob", properties: ["tenant", "blobKey"] }] });
export const AutomationArtifactWriteEntity = table("AutomationArtifactWriteRecord", "automation_artifact_writes", {
  id: text("id", { primary: true }), tenant: text("tenant"), sessionId: reference(() => SessionEntity, "session_id"), runId: reference(() => AutomationRunEntity, "run_id"), sha256: text("sha256"), bytes: integer("bytes"), phase: text("phase"), revision: integer("revision"), record: json("record"),
}, { indexes: [{ name: "ix_automation_artifact_writes_phase", properties: ["phase", "id"] }] });
export const BrowserAutomationRecordEntity = table("BrowserAutomationRecord", "browser_automation_records", {
  ...executionIdentity(), kind: text("kind"), sha256: text("sha256", { nullable: true }), nativeRelease: text("native_release", { nullable: true }),
}, { uniques: [uniqueIndex("ux_browser_automation_request", ["tenant", "sessionId", "kind", "callerId", "requestId"])], indexes: [{ name: "ix_browser_automation_session", properties: ["sessionId", "kind", "id"] }, { name: "ix_browser_automation_pending", properties: ["tenant", "kind", "phase", "id"] }] });
export const ComputerAutomationRecordEntity = table("ComputerAutomationRecord", "computer_automation_records", {
  ...executionIdentity(), kind: text("kind"), sha256: text("sha256", { nullable: true }), nativeRelease: text("native_release", { nullable: true }),
}, { uniques: [uniqueIndex("ux_computer_automation_request", ["tenant", "sessionId", "kind", "callerId", "requestId"])], indexes: [{ name: "ix_computer_automation_session", properties: ["sessionId", "kind", "id"] }, { name: "ix_computer_automation_pending", properties: ["tenant", "kind", "phase", "id"] }] });
export const AUTOMATION_ENTITIES: readonly EntitySchema<any>[] = [AutomationScriptEntity, AutomationRunEntity, AutomationGrantEntity, AutomationArtifactEntity, AutomationArtifactWriteEntity, BrowserAutomationRecordEntity, ComputerAutomationRecordEntity];
export const AUTOMATION_ENTITY_OF_RECORD: Readonly<Record<string, RecordEntity>> = {
  AutomationScript: { entity: AutomationScriptEntity, fields: Object.keys(newAutomationScript({ tenant: "default", sessionId: "s", name: "n", sourceSha256: "h", manifest: { apiVersion: 1, language: "typescript" }, createdAt: new Date(0), updatedAt: new Date(0) })) },
};
