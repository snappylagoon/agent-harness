
import { hotIndexesFor } from "./Indexes";
import type { EntitySchema } from "@mikro-orm/core";

import { type RecordEntity, epoch, integer, json, nullableText, table, text } from "./Columns";

export const EventLogEntity: EntitySchema<any> = table(
  "EventLog",
  "events",
  {
    seq: integer("seq", { primary: true, autoincrement: true }),
    id: text("id"),
    type: text("type"),
    source: text("source"),
    subject: nullableText("subject"),
    time: text("time"),
    data: json("data"),
  },
  {
    uniques: [{ name: "uq_events_id", properties: ["id"] }],
    indexes: [
      ...hotIndexesFor("events"),
      { name: "ix_events_type_seq", properties: ["type", "seq"] },
      { name: "ix_events_subject_seq", properties: ["subject", "seq"] },
    ],
  },
);

export const EventConsumerEntity: EntitySchema<any> = table("EventConsumer", "event_consumers", {
  name: text("name", { primary: true }),
  lastSeq: integer("last_seq"),
  owner: nullableText("owner"),
  leaseUntil: epoch("lease_until"),
  updatedAt: epoch("updated_at", { nullable: false }),
});

export const EventDeadLetterEntity: EntitySchema<any> = table(
  "EventDeadLetter",
  "event_dead_letters",
  {
    id: text("id", { primary: true }),
    consumer: text("consumer"),
    seq: integer("seq"),
    error: text("error"),
    attempts: integer("attempts"),
    failedAt: text("failed_at"),
  },
  { indexes: [{ name: "ix_event_dead_letters_consumer", properties: ["consumer", "seq"] }] },
);

export const EVENTS_ENTITIES: readonly EntitySchema<any>[] = [EventLogEntity, EventConsumerEntity, EventDeadLetterEntity];

export const EVENTS_ENTITY_OF_RECORD: Readonly<Record<string, RecordEntity>> = {
  EventLog: { entity: EventLogEntity, fields: ["seq", "id", "type", "source", "subject", "time", "data"] },
  EventConsumer: { entity: EventConsumerEntity, fields: ["name", "lastSeq", "owner", "leaseUntil", "updatedAt"] },
  EventDeadLetter: { entity: EventDeadLetterEntity, fields: ["id", "consumer", "seq", "error", "attempts", "failedAt"] },
};
