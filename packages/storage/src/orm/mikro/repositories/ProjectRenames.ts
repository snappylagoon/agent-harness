import { createHash } from "node:crypto";
import { AiErrorCode, newId, type AiCaller } from "@agent-harness/core";
import type { Project, ProjectRenameReceipt, RenameProjectInput } from "@agent-harness/sessions";
import { SessionConflict, SessionNotFound } from "@agent-harness/sessions/services";
import { EventType } from "@agent-harness/event-bus";
import { eventsCommitted } from "../../../EventWake";
import { ProjectEntity, ProjectRenameReceiptEntity } from "../EntitiesProjects";
import type { MikroUnit } from "../Unit";
import { EVENT_SOURCE } from "./Emit";
import { MikroEventLog } from "./EventLog";
import { savepoint } from "./Support";

export const PROJECT_RENAME_RETRY_MS = 7 * 24 * 60 * 60 * 1_000;
type StoredReceipt = ProjectRenameReceipt & { createdAt: Date; fingerprint: string };
const receiptOf = (row: StoredReceipt): ProjectRenameReceipt => ({
  projectId: row.projectId, operationId: row.operationId, name: row.name,
  updatedAt: new Date(row.updatedAt.getTime()), eventId: row.eventId,
});

/** Internal storage operation. ProjectService authorizes against the locked project before entering. */
export async function renameProjectOnce(unit: MikroUnit, project: Project, caller: AiCaller, input: RenameProjectInput): Promise<ProjectRenameReceipt> {
  const key = { tenant: project.tenant, projectId: project.id, actorId: caller.id, actorKind: caller.kind, operationId: input.operationId };
  const fingerprint = createHash("sha256").update(JSON.stringify([
    EventType.ProjectUpdated, key.tenant, key.projectId, key.actorId, key.actorKind,
    input.name, input.expectedUpdatedAt.getTime(),
  ])).digest("hex");
  let appended = false;
  const result = await savepoint(unit, async () => {
    // Same root-row lock as membership changes; no nested unit or connection lease.
    const current = await unit.one<Project>(ProjectEntity, { tenant: project.tenant, id: project.id }, "update");
    if (current === null) throw new SessionNotFound(AiErrorCode.ProjectNotFound, "project no longer exists");
    const previous = await unit.one<StoredReceipt>(ProjectRenameReceiptEntity, key);
    const now = unit.now();
    if (previous !== null) {
      if (now.getTime() - previous.createdAt.getTime() > PROJECT_RENAME_RETRY_MS) {
        throw new SessionConflict(AiErrorCode.ProjectConflict, "rename operation key is outside its retry window");
      }
      if (previous.fingerprint !== fingerprint) throw new SessionConflict(AiErrorCode.ProjectConflict, "rename operation key was used with a different command");
      return receiptOf(previous);
    }
    if (current.updatedAt.getTime() !== input.expectedUpdatedAt.getTime()) {
      throw new SessionConflict(AiErrorCode.ProjectConflict, "project changed since it was read", { latestUpdatedAt: current.updatedAt.toISOString() });
    }
    const updatedAt = new Date(Math.max(now.getTime(), current.updatedAt.getTime() + 1));
    const name = input.name.trim();
    const changed = await unit.update(ProjectEntity, { tenant: current.tenant, id: current.id, updatedAt: input.expectedUpdatedAt }, { name, updatedAt });
    if (changed !== 1) throw new SessionConflict(AiErrorCode.ProjectConflict, "project changed since it was read", { latestUpdatedAt: current.updatedAt.toISOString() });
    const receipt = { ...key, name, updatedAt, eventId: newId(), createdAt: now, fingerprint };
    await unit.insert(ProjectRenameReceiptEntity, receipt);
    // Keep minimal expired-key tombstones, but discard old receipt payloads on
    // successful project activity. Never delete keys and accidentally permit reuse.
    await unit.update(ProjectRenameReceiptEntity, {
      tenant: current.tenant, projectId: current.id,
      createdAt: { $lt: new Date(now.getTime() - PROJECT_RENAME_RETRY_MS) }, name: { $ne: "" },
    }, { name: "", fingerprint: "" });
    await new MikroEventLog(unit).append({
      id: receipt.eventId, type: EventType.ProjectUpdated, source: EVENT_SOURCE, subject: current.id, time: now.toISOString(),
      data: { project_id: current.id, tenant: current.tenant, owner_id: current.ownerId,
        actor_id: caller.id, actor_kind: caller.kind, updated_at: updatedAt.toISOString() },
    });
    appended = true;
    return receiptOf(receipt);
  });
  // Install the wake only after the savepoint succeeds. The existing unit clears it on rollback.
  if (appended) unit.afterCommit(eventsCommitted);
  return result;
}
