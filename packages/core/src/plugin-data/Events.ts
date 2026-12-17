/** The change event of a plugin collection (docs/PLUGIN_DATA.md, "Change events"): one row of `plugin_events` per write, in the wire shape (snake_case). */

/** What a write did to a record. A purge is not an op: it removes the events with the rows. */
export const PluginChangeOp = {
  Create: "create",
  Update: "update",
  Delete: "delete",
} as const;
export type PluginChangeOp = (typeof PluginChangeOp)[keyof typeof PluginChangeOp];

/** The value of a field marked `secret` in `before`, `after`: the name stays in `changed`, the value never leaves the write. */
export const PLUGIN_EVENT_REDACTED = "[redacted]";

/** How long the change events stay: older than `days`, or beyond the newest `rows` per tenant, are pruned (a replay past them is `cursor_expired`). */
export const PLUGIN_EVENT_RETENTION = { days: 7, rows: 100_000 } as const;

export type PluginChangeEvent = {
  /** A id (a UUID, newId): the dedupe key of a consumer. */
  id: string;
  /** The order of the events of one tenant: the replay cursor (`after_seq`). */
  seq: number;
  plugin: string;
  collection: string;
  record_id: string;
  op: PluginChangeOp;
  /** The record data before the write; null on create, or when the payload went over the size cap. */
  before: Record<string, unknown> | null;
  /** The record data after the write; null on delete, or when the payload went over the size cap. */
  after: Record<string, unknown> | null;
  /** The names of the fields that differ (secret fields included, no values). Null on create and delete are full lists of the fields set. */
  changed: string[] | null;
  /** The record version after the write. */
  version: number;
  schema_version: number;
  scope_kind: string;
  scope_id: string;
  occurred_at: string;
  caused_by: Record<string, unknown> | null;
  correlation_id: string | null;
  /** How many reactions deep the write is (0 for a direct write): the loop stop. */
  depth: number;
};
