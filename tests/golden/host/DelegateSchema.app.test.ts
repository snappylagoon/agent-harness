import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { PluginCapability } from "@agent-harness/kernel";
import { HARNESS_PREFIX } from "@agent-harness/protocol";

import { spawnSidecar } from "../../../scripts/golden/SpawnSidecar";
import type { SpawnedSidecar } from "../../../scripts/golden/SpawnSidecar";


const GATE_ID = "task-board";

type CapabilityRow = { readonly capability: string; readonly state: string };
type PluginRow = { readonly id: string; readonly status: string; readonly capabilities: readonly CapabilityRow[] };

let sidecar: SpawnedSidecar;
let gate: PluginRow | undefined;
let pluginIds: readonly string[] = [];

beforeAll(async () => {
  sidecar = await spawnSidecar({ id: "R4A" });
  const { status, body } = await sidecar.fetchJson(`${HARNESS_PREFIX}/plugins`);
  expect(status).toBe(200);
  const data = (body as { data: { items?: readonly PluginRow[] } | readonly PluginRow[] }).data;
  const rows = Array.isArray(data) ? data : ((data as { items?: readonly PluginRow[] }).items ?? []);
  pluginIds = rows.map((row) => row.id);
  gate = rows.find((row) => row.id === GATE_ID);
}, 60_000);

afterAll(async () => {
  await sidecar?.stop();
}, 30_000);

describe("delegate schema source in the sidecar (r4, app)", () => {
  test("the consumer plugin set mounts Task Board without the legacy issue gate", () => {
    expect(gate).toBeDefined();
    expect(gate?.status).toBe("mounted");
    expect(pluginIds).not.toContain("issue-gate");
  });

  test("Task Board holds the canonical assignment_options grant", () => {
    const row = gate?.capabilities.find((capability) => capability.capability === PluginCapability.AssignmentOptions);
    expect(row?.state).toBe("granted");
  });
});
