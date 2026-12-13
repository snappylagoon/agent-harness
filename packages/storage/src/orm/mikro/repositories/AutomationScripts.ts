import { AutomationScriptState } from "@agent-harness/protocol";
import { EventType } from "@agent-harness/event-bus";
import type { AutomationScript, IAutomationScriptRepository } from "@agent-harness/sessions";
import { AutomationScriptEntity } from "../EntitiesAutomation";
import type { MikroUnit } from "../Unit";
import { emitEvent } from "./Emit";

export class MikroAutomationScriptRepository implements IAutomationScriptRepository {
  constructor(private readonly unit: MikroUnit) {}
  async add(script: AutomationScript): Promise<void> {
    await this.unit.insert(AutomationScriptEntity, script);
    await this.changed(script);
  }
  async get(id: string): Promise<AutomationScript | null> { return this.unit.one(AutomationScriptEntity, { id }); }
  async list(sessionId: string, options: { limit: number; cursor?: string }): Promise<AutomationScript[]> {
    return this.unit.rows(AutomationScriptEntity, { sessionId, state: AutomationScriptState.Active, ...(options.cursor === undefined ? {} : { id: { $gt: options.cursor } }) }, { orderBy: { id: "asc" }, limit: options.limit });
  }
  async replace(script: AutomationScript, expectedRevision: number): Promise<boolean> {
    const changed = await this.unit.update(AutomationScriptEntity, { id: script.id, revision: expectedRevision, state: AutomationScriptState.Active }, script);
    if (changed === 0) return false;
    await this.changed(script);
    return true;
  }
  private async changed(script: AutomationScript): Promise<void> {
    if (script.sessionId.length === 0) throw new Error("automation script requires a session");
    await emitEvent(this.unit, EventType.AutomationScriptChanged, script.id, { session_id: script.sessionId, script_id: script.id, revision: script.revision, state: script.state });
  }
}
