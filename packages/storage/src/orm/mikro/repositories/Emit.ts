import { newId } from "@agent-harness/core";
/**
 * `emitEvent`: a repository appends the event of its write to the `events` table in the unit's own transaction (docs/EVENT_BUS.md),
 * so a rollback publishes nothing and a commit publishes once. The readers of this process wake after the commit.
 * Data carries ids and small state only, in snake_case (the wire).
 */

import { type EventTypeName } from "@agent-harness/event-bus";
import { eventsCommitted } from "../../../EventWake";
import type { MikroUnit } from "../Unit";
import { MikroEventLog } from "./EventLog";
import { SessionEntity } from "../Entities";

export const EVENT_SOURCE = "host";

export async function emitEvent(unit: MikroUnit, type: EventTypeName, subject: string | null, data: Record<string, unknown>): Promise<void> {
  // Capture authority in the same transaction as the fact. Deletes supply the pre-delete identity themselves.
  const session = typeof data["session_id"] === "string"
    ? await unit.one<{ tenant: string; ownerId: string }>(SessionEntity, { id: data["session_id"] }) : null;
  const provenance = session === null ? {} : { tenant: session.tenant, owner_id: session.ownerId };
  await new MikroEventLog(unit).append({
    id: newId(),
    type,
    source: EVENT_SOURCE,
    subject,
    time: unit.now().toISOString(),
    data: { ...data, ...provenance },
  });
  unit.afterCommit(eventsCommitted);
}
