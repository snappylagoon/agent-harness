
import type { ISessionFolderRepository, SessionFolder, SessionFolderPrefs } from "@agent-harness/sessions";
import { EventType } from "@agent-harness/event-bus";
import type { SessionFoldersChangedData } from "@agent-harness/event-bus";
import { SessionFolderEntity, SessionFolderPrefsEntity } from "../Entities";
import type { MikroUnit } from "../Unit";
import { emitEvent } from "./Emit";

export class MikroSessionFolderRepository implements ISessionFolderRepository {
  constructor(private readonly unit: MikroUnit) {}

  private async emit(sessionId: string): Promise<void> {
    await emitEvent(this.unit, EventType.SessionFoldersChanged, sessionId, { session_id: sessionId } satisfies SessionFoldersChangedData);
  }

  async list(sessionId: string): Promise<readonly SessionFolder[]> {
    return await this.unit.rows<SessionFolder>(SessionFolderEntity, { sessionId }, { orderBy: { position: "asc", createdAt: "asc", pathKey: "asc" } });
  }

  async prefs(sessionId: string): Promise<SessionFolderPrefs | null> {
    return await this.unit.one<SessionFolderPrefs>(SessionFolderPrefsEntity, { sessionId });
  }

  async add(row: SessionFolder): Promise<void> {
    const key = { sessionId: row.sessionId, pathKey: row.path.toLowerCase() };
    const changed = await this.unit.update(SessionFolderEntity, key, { access: row.access, position: row.position });
    if (changed === 0) await this.unit.insert(SessionFolderEntity, { ...row, pathKey: key.pathKey });
    await this.emit(row.sessionId);
  }

  async remove(sessionId: string, path: string): Promise<number> {
    const count = await this.unit.delete(SessionFolderEntity, { sessionId, pathKey: path.toLowerCase() });
    if (count > 0) await this.emit(sessionId);
    return count;
  }

  async setAccess(sessionId: string, path: string, access: string): Promise<number> {
    const count = await this.unit.update(SessionFolderEntity, { sessionId, pathKey: path.toLowerCase() }, { access });
    if (count > 0) await this.emit(sessionId);
    return count;
  }

  async setProjectFolders(sessionId: string, enabled: boolean): Promise<void> {
    const changed = await this.unit.update(SessionFolderPrefsEntity, { sessionId }, { projectFoldersEnabled: enabled });
    if (changed === 0) await this.unit.insert(SessionFolderPrefsEntity, { sessionId, projectFoldersEnabled: enabled, seededAt: null });
    await this.emit(sessionId);
  }

  async seedOnce(sessionId: string, library: readonly SessionFolder[], now: Date): Promise<boolean> {
    if ((await this.unit.one(SessionFolderPrefsEntity, { sessionId })) === null) {
      try {
        await this.unit.insert(SessionFolderPrefsEntity, { sessionId, projectFoldersEnabled: false, seededAt: null });
      } catch {
      }
    }
    if ((await this.unit.race(SessionFolderPrefsEntity, { sessionId, seededAt: null }, { seededAt: now })) === 0) return false;
    const have = new Set((await this.list(sessionId)).map((row) => row.pathKey));
    for (const row of library) {
      const pathKey = row.path.toLowerCase();
      if (have.has(pathKey)) continue;
      have.add(pathKey);
      await this.unit.insert(SessionFolderEntity, { ...row, sessionId, pathKey });
    }
    await this.emit(sessionId);
    return true;
  }
}
