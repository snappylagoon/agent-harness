import { newId } from "@agent-harness/core";
/**
 * `emitEvent`: a repository appends the event of its write to the `events` table in the unit's own transaction (docs/EVENT_BUS.md),
 * so a rollback publishes nothing and a commit publishes once. The readers of this process wake after the commit.
 * Data carries ids and small state only, in snake_case (the wire).
 */

import { type EventActorKind, type EventTypeName } from "@agent-harness/event-bus";
import { eventsCommitted } from "../../../EventWake";
import type { MikroUnit } from "../Unit";
import { MikroEventLog } from "./EventLog";
import { SessionEntity } from "../Entities";

export const EVENT_SOURCE = "host";

export interface EmitOptions {
  /** The provenance tenant: when given, the session is not read. */
  tenant?: string;
  /** The session owner, when the caller supplied the session's tenant. */
  ownerId?: string;
  /** Who acted: written as `actor_id` and `actor_kind` in data, never otherwise. */
  actor?: { id: string; kind: EventActorKind };
}

export async function emitEvent(
  unit: MikroUnit,
  type: EventTypeName,
  subject: string | null,
  data: Record<string, unknown>,
  options?: EmitOptions,
): Promise<void> {
  // Capture authority in the same transaction as the fact. Deletes supply the pre-delete identity themselves.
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
