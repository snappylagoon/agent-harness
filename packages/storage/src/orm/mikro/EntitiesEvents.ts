/**
 * The mikro adapter's schema, part: the event log (`events`), the durable consumers' offsets and leases (`event_consumers`) and
 * the parked events (`event_dead_letters`). Named apart from `SessionAppliedEventEntity` (the per-turn applied events table).
 */

import { hotIndexesFor } from "./Indexes";
import type { EntitySchema } from "@mikro-orm/core";

import { type RecordEntity, epoch, integer, json, nullableText, table, text } from "./Columns";

// `seq` is an autoincrement integer key: AUTOINCREMENT on SQLite (a seq is never reused), a sequence on PostgreSQL.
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

/** This group's entities, in the order `createSchema` may make them. */
export const EVENTS_ENTITIES: readonly EntitySchema<any>[] = [EventLogEntity, EventConsumerEntity, EventDeadLetterEntity];

/** The records are plain types (`EventLog.ts` of the port), so their fields are listed here. */
export const EVENTS_ENTITY_OF_RECORD: Readonly<Record<string, RecordEntity>> = {
  EventLog: { entity: EventLogEntity, fields: ["seq", "id", "type", "source", "subject", "time", "data"] },
  EventConsumer: { entity: EventConsumerEntity, fields: ["name", "lastSeq", "owner", "leaseUntil", "updatedAt"] },
  EventDeadLetter: { entity: EventDeadLetterEntity, fields: ["id", "consumer", "seq", "error", "attempts", "failedAt"] },
};
