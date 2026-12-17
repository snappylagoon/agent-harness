import { PluginDataFieldType, PluginDataFilterOp } from "@agent-harness/core";
import type { PluginChangeEvent, PluginDataFilter, PluginDataFilterLeaf, PluginDataScalar } from "@agent-harness/core";

/**
 * Whether a change event matches a parsed record filter (`parsePluginFilter`): the same grammar as `plugin_data.list`, evaluated in memory
 * on the record the event carries (`after`; a delete has only `before`). An event with neither payload (over the size cap, or `ids` only
 * stripped later) has no data: a filter on a data field then matches nothing.
 */
export function eventMatchesFilter(filter: PluginDataFilter, event: PluginChangeEvent): boolean {
  const data = event.after ?? event.before ?? {};
  return holds(filter, event, data);
}

function holds(node: PluginDataFilter, event: PluginChangeEvent, data: Readonly<Record<string, unknown>>): boolean {
  if ("and" in node) {
    return node.and.every((child) => holds(child, event, data));
  }
  if ("or" in node) {
    return node.or.some((child) => holds(child, event, data));
  }
  if ("not" in node) {
    return !holds(node.not, event, data);
  }
  return leafHolds(node, valueOf(node.field, event, data));
}

function valueOf(field: string, event: PluginChangeEvent, data: Readonly<Record<string, unknown>>): unknown {
  if (field === "id") {
    return event.record_id;
  }
  if (field === "version") {
    return event.version;
  }
  return data[field] ?? null;
}

/** A `time` field is compared as epoch milliseconds, whatever its text form. */
function comparable(type: string, value: unknown): unknown {
  if (type === PluginDataFieldType.Time && typeof value === "string") {
    const ms = Date.parse(value);
    return Number.isNaN(ms) ? value : ms;
  }
  return value;
}

function leafHolds(leaf: PluginDataFilterLeaf, raw: unknown): boolean {
  if (leaf.op === PluginDataFilterOp.Exists) {
    return raw !== null && raw !== undefined;
  }
  const actual = comparable(leaf.type, raw) as PluginDataScalar | null;
  const wanted = Array.isArray(leaf.value) ? leaf.value.map((one) => comparable(leaf.type, one)) : comparable(leaf.type, leaf.value);
  if (leaf.op === PluginDataFilterOp.In) {
    return actual !== null && (wanted as readonly unknown[]).includes(actual);
  }
  if (leaf.op === PluginDataFilterOp.Ne) {
    return actual !== wanted;
  }
  if (actual === null || actual === undefined) {
    return false;
  }
  switch (leaf.op) {
    case PluginDataFilterOp.Eq:
      return actual === wanted;
    case PluginDataFilterOp.Prefix:
      return typeof actual === "string" && typeof wanted === "string" && actual.startsWith(wanted);
    case PluginDataFilterOp.Lt:
      return actual < (wanted as PluginDataScalar);
    case PluginDataFilterOp.Lte:
      return actual <= (wanted as PluginDataScalar);
    case PluginDataFilterOp.Gt:
      return actual > (wanted as PluginDataScalar);
    case PluginDataFilterOp.Gte:
      return actual >= (wanted as PluginDataScalar);
    default:
      return false;
  }
}
