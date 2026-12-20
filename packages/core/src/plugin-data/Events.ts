
export const PluginChangeOp = {
  Create: "create",
  Update: "update",
  Delete: "delete",
} as const;
export type PluginChangeOp = (typeof PluginChangeOp)[keyof typeof PluginChangeOp];

export const PLUGIN_EVENT_REDACTED = "[redacted]";

export const PLUGIN_EVENT_RETENTION = { days: 7, rows: 100_000 } as const;

export type PluginChangeEvent = {
  id: string;
  seq: number;
  plugin: string;
  collection: string;
  record_id: string;
  op: PluginChangeOp;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  changed: string[] | null;
  version: number;
  schema_version: number;
  scope_kind: string;
  scope_id: string;
  occurred_at: string;
  caused_by: Record<string, unknown> | null;
  correlation_id: string | null;
  depth: number;
};
