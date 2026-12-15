import { expect, test } from "bun:test";
import golden from "../fixtures/browser-driver-script/golden.json";
import { BrowserActionReceiptWireSchema, BrowserRefusalCode, BrowserUncertainCode, BROWSER_CONTROLLER_LIMITS } from "@agent-harness/protocol/BrowserAutomation";
import { BROWSER_DRIVER_RESULT_CODE_MAP, BrowserDriverActionKind, BrowserDriverActRequestWireSchema, BrowserDriverResultCode, BrowserDriverResultWireSchema, BrowserDriverSnapshotRequestWireSchema, EngineCapability, EngineCapabilitiesWireSchema, browserDriverActRequest, browserDriverResult, browserDriverResultToReceiptCode, browserDriverSnapshotRequest } from "@agent-harness/protocol/BrowserDriverScript";
import { toWire } from "@agent-harness/protocol";
const identity = { tenant: "default", session_id: "s", pane_id: "p", instance_id: "i", controller_instance_id: "c", controller_epoch: 1, lease_epoch: 1, grant_id: "g", expires_at: 10000 };
const expected: [string, string, string][] = [
  ["stale_element", "refused", BrowserRefusalCode.StaleElement], ["not_found", "refused", BrowserRefusalCode.StaleElement], ["detached", "refused", BrowserRefusalCode.StaleElement],
  ["not_visible", "refused", BrowserRefusalCode.NotActionable], ["not_enabled", "refused", BrowserRefusalCode.NotActionable], ["occluded", "refused", BrowserRefusalCode.Occluded], ["not_stable", "refused", BrowserRefusalCode.NotStable],
  ["unsupported_kind", "refused", BrowserRefusalCode.UnsupportedTarget], ["invalid_request", "refused", BrowserRefusalCode.InvalidRequest],
  ["timeout", "uncertain", BrowserUncertainCode.MutationOutcomeUnknown], ["outcome_unknown", "uncertain", BrowserUncertainCode.MutationOutcomeUnknown], ["cancelled", "uncertain", BrowserUncertainCode.CancelledAfterDispatch],
];
test.each(expected)("result code %s maps to %s %s", (code, kind, target) => {
  expect(browserDriverResultToReceiptCode(code as never)).toEqual({ kind, code: target });
});
test("the map is total and every target is a valid receipt code", () => {
  expect(Object.keys(BROWSER_DRIVER_RESULT_CODE_MAP).sort()).toEqual(Object.values(BrowserDriverResultCode).sort());
  for (const { kind, code } of Object.values(BROWSER_DRIVER_RESULT_CODE_MAP)) expect(BrowserActionReceiptWireSchema.safeParse({ identity, action_id: "a", kind, code }).success).toBe(true);
});
test("the golden fixture covers every action kind, result code and capability", () => {
  expect(golden.act_requests.map(r => r.kind).sort()).toEqual(Object.values(BrowserDriverActionKind).sort());
  expect(golden.results.flatMap(r => "code" in r ? [r.code] : []).sort()).toEqual(Object.values(BrowserDriverResultCode).sort());
  expect(Object.keys(golden.capabilities).sort()).toEqual(Object.values(EngineCapability).sort());
});
test.each([
  ["snapshot request", golden.snapshot_request, BrowserDriverSnapshotRequestWireSchema, browserDriverSnapshotRequest],
  ["scoped snapshot request", golden.snapshot_request_scoped, BrowserDriverSnapshotRequestWireSchema, browserDriverSnapshotRequest],
  ...golden.act_requests.map(r => [`act ${r.kind}`, r, BrowserDriverActRequestWireSchema, browserDriverActRequest] as const),
  ...golden.results.map((r, i) => [`result ${i} ${r.status}`, r, BrowserDriverResultWireSchema, browserDriverResult] as const),
] as const)("fixture %s parses and round-trips", (_name, wire, schema, parse) => {
  expect(schema.safeParse(wire).success).toBe(true);
  expect(toWire(schema as never, (parse as (v: unknown) => unknown)(wire))).toEqual(wire);
});
test("capabilities fixture parses and rejects unknown flags", () => {
  expect(EngineCapabilitiesWireSchema.safeParse(golden.capabilities).success).toBe(true);
  expect(EngineCapabilitiesWireSchema.safeParse({ ...golden.capabilities, eval: true }).success).toBe(false);
});
test.each([
  ["unknown key", BrowserDriverActRequestWireSchema, { ...golden.act_requests[0], script: "x" }],
  ["deadline over the cap", BrowserDriverActRequestWireSchema, { ...golden.act_requests[0], deadline_ms: BROWSER_CONTROLLER_LIMITS.actionDurationMs + 1 }],
  ["text on a click", BrowserDriverActRequestWireSchema, { ...golden.act_requests[0], text: "x" }],
  ["type without text", BrowserDriverActRequestWireSchema, { ...golden.act_requests[2], text: null }],
  ["maxNodes over the cap", BrowserDriverSnapshotRequestWireSchema, { ...golden.snapshot_request, max_nodes: BROWSER_CONTROLLER_LIMITS.snapshotNodes + 1 }],
  ["snapshot unknown key", BrowserDriverSnapshotRequestWireSchema, { ...golden.snapshot_request, extra: 1 }],
  ["ok with a code", BrowserDriverResultWireSchema, { status: "ok", code: "occluded", mutated: false }],
  ["refused without a code", BrowserDriverResultWireSchema, { status: "refused", mutated: false }],
  ["refused with an uncertain code", BrowserDriverResultWireSchema, { status: "refused", code: "timeout", mutated: false }],
])("rejects %s", (_name, schema, value) => {
  expect(schema.safeParse(value).success).toBe(false);
});
