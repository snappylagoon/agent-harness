import { AiErrorCode, PluginDataFieldType, PluginDataFilterOp, PluginDataOrderDirection } from "@agent-harness/core";
import type { PluginDataFilter } from "@agent-harness/core";
import { DEFAULT_TENANT } from "../records";
import type { PluginRecord } from "../records";
import { SessionConflict } from "../Errors";
import type { TraceSettings } from "../Trace";
import { requireSessionTracePrefix, sessionPrefix, traceSettings } from "../Trace";
import type { SessionEnv } from "./Support";

const KEY = { tenant: DEFAULT_TENANT, plugin: "session-trace-cleanup", collection: "deletions", scopeKind: "global", scopeId: "" } as const;
const NAMESPACES = { ...KEY, collection: "namespaces" };
const WRITES = { ...KEY, collection: "writes" };
export const SessionTraceCleanupPhase = { Pending: "pending", Retained: "retained", Purged: "purged" } as const;
export type TraceCleanupOutcome = { phase: "purged" } | { phase: "pending" | "retained"; error: string };
const conflict = (message: string): never => { throw new SessionConflict(AiErrorCode.VersionConflict, message); };

export async function sessionTraceIdReserved(env: SessionEnv, id: string): Promise<boolean> {
  return await env.uow.pluginData.get(NAMESPACES, id.toLowerCase()) !== null || await env.uow.pluginData.get(KEY, id) !== null;
}

/** Record only actual trace writes. Observation is not exclusive namespace ownership. */
export async function recordSessionTraceStore(env: SessionEnv, id: string, trace: TraceSettings | null = env.trace): Promise<void> {
  if (trace === null || !traceSettings(trace).write) return;
  const scope = trace.store.cleanupScope;
  const evidence = await env.uow.pluginData.get(WRITES, id);
  const heldScopes = evidence?.data["stores"];
  const scopes = Array.isArray(heldScopes) ? heldScopes.filter((value): value is string => typeof value === "string") : [];
  await env.uow.pluginData.upsert(WRITES, id, { phase: "active", stores: scope ? [...new Set([...scopes, scope])] : scopes, ownership: "observed" });
  const key = id.toLowerCase();
  const row = await env.uow.pluginData.get(NAMESPACES, key);
  const ambiguous = { owner: null, origin: "legacy", phase: "ambiguous", stores: [] };
  if (row === null) {
    // Upsert uses INSERT ON CONFLICT, so concurrent aliases cannot fail a turn
    // with an unhandled primary-key collision. A raced claim is untrusted.
    const claimed = await env.uow.pluginData.upsert(NAMESPACES, key, { owner: id, origin: "observed", phase: "active", stores: scope ? [scope] : [] });
    if (claimed === null || claimed.version !== 1) await env.uow.pluginData.upsert(NAMESPACES, key, ambiguous);
    return;
  }
  if (row.data["owner"] !== id || row.data["phase"] !== "active") {
    await env.uow.pluginData.upsert(NAMESPACES, key, ambiguous);
    return;
  }
  if (row.data["origin"] === "legacy") return;
  const stores = Array.isArray(row.data["stores"]) ? row.data["stores"].filter((value): value is string => typeof value === "string") : [];
  const next = { ...row.data, origin: scope ? row.data["origin"] : "legacy", stores: scope ? [...new Set([...stores, scope])] : [] };
  if (await env.uow.pluginData.update(NAMESPACES, key, next, row.version) === null) await env.uow.pluginData.upsert(NAMESPACES, key, ambiguous);
}

export async function sessionTraceCleanupNamespace(env: SessionEnv, id: string): Promise<PluginRecord | null> {
  return env.uow.pluginData.get(NAMESPACES, id.toLowerCase());
}

export async function queueSessionTraceCleanup(env: SessionEnv, id: string): Promise<void> {
  const prefix = sessionPrefix(id);
  requireSessionTracePrefix(prefix);
  const evidence = await env.uow.pluginData.get(WRITES, id);
  if (evidence === null) return;
  const namespace = await env.uow.pluginData.get(NAMESPACES, id.toLowerCase());
  // No recorded write is not evidence that old files belong to this session.
  // Leave them alone without inventing a reservation or retry ticket.
  if (namespace === null) return;
  const stores = namespace?.data["stores"];
  const known = evidence.data["ownership"] === "verified" && namespace?.data["owner"] === id && namespace.data["origin"] === "created" && Array.isArray(stores) && stores.length === 1 && typeof stores[0] === "string";
  const created = await env.uow.pluginData.create(KEY, id, {
    phase: known ? SessionTraceCleanupPhase.Pending : SessionTraceCleanupPhase.Retained,
    prefix, storeScope: known ? stores[0] : null,
    ownership: known ? "trace_creation" : "ambiguous_legacy",
    attempts: 0, nextAttemptAt: 0, lastError: known ? null : "trace creation ownership is unavailable or ambiguous",
  });
  if (created === null) conflict("session trace cleanup ticket already exists");
  await env.uow.pluginData.update(WRITES, id, { ...evidence.data, phase: "deleted" }, evidence.version);
  if (namespace?.data["owner"] === id && await env.uow.pluginData.update(NAMESPACES, namespace.id, { ...namespace.data, phase: "deleted" }, namespace.version) === null) conflict("session trace namespace changed during deletion");
}

export async function sessionTraceCleanupTicket(env: SessionEnv, id: string): Promise<PluginRecord | null> {
  return env.uow.pluginData.get(KEY, id);
}

export async function pendingSessionTraceCleanup(env: SessionEnv, limit: number, ids?: readonly string[]): Promise<readonly PluginRecord[]> {
  const phase: PluginDataFilter = { field: "phase", op: PluginDataFilterOp.Eq, type: PluginDataFieldType.Text, value: SessionTraceCleanupPhase.Pending };
  const due: PluginDataFilter = { or: [
    { field: "nextAttemptAt", op: PluginDataFilterOp.Lte, type: PluginDataFieldType.Int, value: env.clock.now().getTime() },
    { not: { field: "nextAttemptAt", op: PluginDataFilterOp.Exists, type: PluginDataFieldType.Int } },
  ] };
  const selected: PluginDataFilter[] = ids === undefined ? [] : [{ field: "id", op: PluginDataFilterOp.In, type: PluginDataFieldType.Text, value: ids.slice(0, 100) }];
  const filter: PluginDataFilter = { and: [phase, due, ...selected] };
  return (await env.uow.pluginData.query([KEY], { limit: Math.max(1, Math.min(4, limit)), filter, order: [{ field: "updated_at", dir: PluginDataOrderDirection.Asc, type: PluginDataFieldType.Int }] })).rows;
}

export async function recordSessionTraceCleanup(env: SessionEnv, ticket: PluginRecord, outcome: TraceCleanupOutcome): Promise<void> {
  const attempts = Number(ticket.data["attempts"] ?? 0) + 1;
  await env.uow.pluginData.update(KEY, ticket.id, {
    ...ticket.data, phase: outcome.phase, attempts,
    nextAttemptAt: env.clock.now().getTime() + Math.min(3_600_000, 5000 * 2 ** Math.min(attempts - 1, 10)),
    lastError: outcome.phase === SessionTraceCleanupPhase.Purged ? null : outcome.error.slice(0, 2000),
  }, ticket.version);
}
