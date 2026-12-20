import { newId } from "@agent-harness/core";

import { type EventActorKind, type EventTypeName } from "@agent-harness/event-bus";
import { eventsCommitted } from "../../../EventWake";
import type { MikroUnit } from "../Unit";
import { MikroEventLog } from "./EventLog";
import { SessionEntity } from "../Entities";

export const EVENT_SOURCE = "host";

export interface EmitOptions {
  tenant?: string;
  ownerId?: string;
  actor?: { id: string; kind: EventActorKind };
}

export async function emitEvent(
  unit: MikroUnit,
  type: EventTypeName,
  subject: string | null,
  data: Record<string, unknown>,
  options?: EmitOptions,
): Promise<void> {
  let provenance: Record<string, string> = {};
  if (options?.tenant !== undefined) {
    provenance = { tenant: options.tenant, ...(options.ownerId === undefined ? {} : { owner_id: options.ownerId }) };
  } else if (typeof data["session_id"] === "string") {
    const [session] = await unit.rows<{ tenant: string; ownerId: string }>(
      SessionEntity, { id: data["session_id"] }, { fields: ["tenant", "ownerId"], limit: 1 },
    );
    if (session !== undefined) provenance = { tenant: session.tenant, owner_id: session.ownerId };
  }
  const actor = options?.actor === undefined ? {} : { actor_id: options.actor.id, actor_kind: options.actor.kind };
  await new MikroEventLog(unit).append({
    id: newId(),
    type,
    source: EVENT_SOURCE,
    subject,
    time: unit.now().toISOString(),
    data: { ...data, ...provenance, ...actor },
  });
  unit.afterCommit(eventsCommitted);
}
