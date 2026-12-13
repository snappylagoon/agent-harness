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

export const EVENT_SOURCE = "host";

export async function emitEvent(unit: MikroUnit, type: EventTypeName, subject: string | null, data: Record<string, unknown>): Promise<void> {
  await new MikroEventLog(unit).append({
    id: newId(),
    type,
    source: EVENT_SOURCE,
    subject,
    time: unit.now().toISOString(),
    data,
  });
  unit.afterCommit(eventsCommitted);
}
