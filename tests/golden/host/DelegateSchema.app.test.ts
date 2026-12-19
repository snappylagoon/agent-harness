import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { PluginCapability } from "@agent-harness/kernel";
import { HARNESS_PREFIX } from "@agent-harness/protocol";

import { spawnSidecar } from "../../../scripts/golden/SpawnSidecar";
import type { SpawnedSidecar } from "../../../scripts/golden/SpawnSidecar";

// Step r4 (tier app, free): the packaged consumer plugin set still holds the bundled issue-gate row with `delegate_options`, checked from
// the outside on a sidecar started as the desktop shell starts it (the compiled exe when GOLDEN_SIDECAR_EXE is set, else the source entry).
// No live model, no credential. This file is not a `*.golden.test.ts`: no golden manifest, title table or path map lists it, so the golden
// runner does not discover it; the owner runs it by hand (`bun test tests/golden/host/DelegateSchema.app.test.ts`).
//
// What is observable: the sidecar has no route that lists the tools of a session or the request a delegate tool schema is built into, and
// it has no fake-provider request capture. The route `GET /api/v1/harness/plugins` lists each mounted plugin with its capability rows. So
// this test proves the cause of the schema: the issue-gate plugin is mounted and `delegate_options` is granted to it (a bundled plugin that
// declares a capability has it granted). The effect (a project chat's delegate tool carries `issue` and `task_folder`; a chat with no
// project carries neither) is proved by tests/host/PluginDelegates.test.ts in the sources. What the owner runs for the packaged bundle:
//   bun scripts/BundledGrepProof.ts --kind compiled --work <new folder>   (the new key inside a compiled bundle)
// and the G62 live step (a real delegation in the app).

const GATE_ID = "task-board";

type CapabilityRow = { readonly capability: string; readonly state: string };
type PluginRow = { readonly id: string; readonly status: string; readonly capabilities: readonly CapabilityRow[] };

let sidecar: SpawnedSidecar;
let gate: PluginRow | undefined;

beforeAll(async () => {
  sidecar = await spawnSidecar({ id: "R4A" });
  const { status, body } = await sidecar.fetchJson(`${HARNESS_PREFIX}/plugins`);
  expect(status).toBe(200);
  const data = (body as { data: { items?: readonly PluginRow[] } | readonly PluginRow[] }).data;
  const rows = Array.isArray(data) ? data : ((data as { items?: readonly PluginRow[] }).items ?? []);
  gate = rows.find((row) => row.id === GATE_ID);
}, 60_000);

afterAll(async () => {
  await sidecar?.stop();
}, 30_000);

describe("delegate schema source in the sidecar (r4, app)", () => {
  test("the consumer plugin set mounts the issue-gate plugin", () => {
    expect(gate).toBeDefined();
    expect(gate?.status).toBe("mounted");
  });

  test("the issue-gate plugin holds delegate_options, granted", () => {
    const row = gate?.capabilities.find((capability) => capability.capability === PluginCapability.DelegateOptions);
    expect(row?.state).toBe("granted");
  });
});
