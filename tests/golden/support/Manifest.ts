import { AiAgentEventKind } from "@agent-harness/agent/events/Kinds";
import { OPERATION_IDS } from "@agent-harness/core/operations/Names";
import type { OperationId } from "@agent-harness/core/operations/Names";
import { SessionEventKind } from "@agent-harness/sessions/Events";

import { PLUGIN_EVENT_NAMES } from "./PluginEvents";
import type { PluginEventName } from "./PluginEvents";

/** What a golden test declares about its journal; the verifier (plan section 3) checks it. Each G-test exports its own manifest. */
export const GOLDEN_TIERS = ["offline", "live", "app"] as const;
export type GoldenTier = (typeof GOLDEN_TIERS)[number];
export const GOLDEN_LANES = ["parallel", "alone"] as const;
export type GoldenLane = (typeof GOLDEN_LANES)[number];
export const GOLDEN_COSTS = ["free", "cents", "dollar"] as const;
export type GoldenCost = (typeof GOLDEN_COSTS)[number];
export const RUN_STATUSES = ["ok", "skipped", "escalated", "failed"] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];

/** A kind of the agent or of the session layer. */
export type EventKind = (typeof AiAgentEventKind)[keyof typeof AiAgentEventKind] | (typeof SessionEventKind)[keyof typeof SessionEventKind];

export type ExpectedEvent = {
  readonly kind: EventKind;
  readonly min: number;
  /** Field equals value on the event (for example `{ field: "state", value: "final_answer" }`). */
  readonly where?: { readonly field: string; readonly value: unknown };
};
export type ExpectedRun = { readonly operation: OperationId; readonly status: RunStatus; readonly skipReason?: string; readonly min: number };
export type ExpectedPluginEvent = { readonly name: PluginEventName; readonly min: number };

export type GoldenManifest = {
  /** `G01`, `G03a` ... */
  readonly id: string;
  readonly tier: GoldenTier;
  readonly lane: GoldenLane;
  readonly cost: GoldenCost;
  readonly events: readonly ExpectedEvent[];
  readonly runs: readonly ExpectedRun[];
  readonly pluginEvents: readonly ExpectedPluginEvent[];
  /** Kinds that must not appear (besides the verifier's own forbidden table). */
  readonly forbidden: readonly EventKind[];
  /** A report-only test: its failure does not fail the gate. */
  readonly advisory?: boolean;
};

const EVENT_KINDS: ReadonlySet<string> = new Set([...Object.values(AiAgentEventKind), ...Object.values(SessionEventKind)]);
const OPERATION_SET: ReadonlySet<string> = new Set(OPERATION_IDS);
const PLUGIN_SET: ReadonlySet<string> = new Set(PLUGIN_EVENT_NAMES);

function oneOf(list: readonly string[], value: string, what: string, id: string): void {
  if (!list.includes(value)) {
    throw new Error(`manifest ${id}: unknown ${what} "${value}"`);
  }
}

function known(set: ReadonlySet<string>, value: string, what: string, id: string): void {
  if (!set.has(value)) {
    throw new Error(`manifest ${id}: unknown ${what} "${value}"`);
  }
}

function count(min: number, what: string, id: string): void {
  if (!Number.isInteger(min) || min < 0) {
    throw new Error(`manifest ${id}: ${what} min must be an integer of 0 or more`);
  }
}

/** Fill the defaults and validate: an unknown kind, operation id, plugin event, status, tier, lane or cost throws. */
export function defineManifest(input: Partial<GoldenManifest> & Pick<GoldenManifest, "id" | "tier" | "cost">): GoldenManifest {
  const manifest: GoldenManifest = {
    lane: "parallel",
    events: [],
    runs: [],
    pluginEvents: [],
    forbidden: [],
    ...input,
  };
  const { id } = manifest;
  if (!/^G\d{2}[a-z]?$/.test(id)) {
    throw new Error(`manifest ${id}: the id must look like G01 or G03a`);
  }
  oneOf(GOLDEN_TIERS, manifest.tier, "tier", id);
  oneOf(GOLDEN_LANES, manifest.lane, "lane", id);
  oneOf(GOLDEN_COSTS, manifest.cost, "cost", id);
  for (const event of manifest.events) {
    known(EVENT_KINDS, event.kind, "event kind", id);
    count(event.min, `event ${event.kind}`, id);
  }
  for (const run of manifest.runs) {
    known(OPERATION_SET, run.operation, "operation", id);
    oneOf(RUN_STATUSES, run.status, "run status", id);
    count(run.min, `run ${run.operation}`, id);
  }
  for (const plugin of manifest.pluginEvents) {
    known(PLUGIN_SET, plugin.name, "plugin event", id);
    count(plugin.min, `plugin event ${plugin.name}`, id);
  }
  for (const kind of manifest.forbidden) {
    known(EVENT_KINDS, kind, "forbidden kind", id);
  }
  return Object.freeze(manifest);
}

/** Whether the runner must run this test with nothing else beside it (it cannot be isolated). */
export function isLaneAlone(manifest: Pick<GoldenManifest, "lane">): boolean {
  return manifest.lane === "alone";
}
