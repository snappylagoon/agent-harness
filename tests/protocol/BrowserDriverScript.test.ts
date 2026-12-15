import { expect, test } from "bun:test";
import golden from "../fixtures/browser-driver-script/golden.json";
import { BrowserActionReceiptWireSchema, BrowserRefusalCode, BrowserUncertainCode, BROWSER_CONTROLLER_LIMITS } from "@agent-harness/protocol/BrowserAutomation";
import { BROWSER_DRIVER_RESULT_CODE_MAP, BROWSER_OBSERVE_LIMITS, BrowserObservationWireSchema, BrowserObserveRequestWireSchema, browserObservation, browserObserveRequest,BrowserDriverActionKind, BrowserDriverActRequestWireSchema, BrowserDriverResultCode, BrowserDriverResultWireSchema, BrowserDriverSnapshotRequestWireSchema, EngineCapability, EngineCapabilitiesWireSchema, browserDriverActRequest, browserDriverResult, browserDriverResultToReceiptCode, browserDriverSnapshotRequest } from "@agent-harness/protocol/BrowserDriverScript";
import { toWire } from "@agent-harness/protocol";
const identity = { tenant: "default", session_id: "s", pane_id: "p", instance_id: "i", controller_instance_id: "c", controller_epoch: 1, lease_epoch: 1, grant_id: "g", expires_at: 10000 };
const expected: [string, "refused" | "uncertain", string][] = [
  ["stale_element", "refused", BrowserRefusalCode.StaleElement], ["not_found", "refused", BrowserRefusalCode.StaleElement], ["detached", "refused", BrowserRefusalCode.StaleElement],
  ["not_visible", "refused", BrowserRefusalCode.NotActionable], ["not_enabled", "refused", BrowserRefusalCode.NotActionable], ["occluded", "refused", BrowserRefusalCode.Occluded], ["not_stable", "refused", BrowserRefusalCode.NotStable],
  ["unsupported_kind", "refused", BrowserRefusalCode.UnsupportedTarget], ["invalid_request", "refused", BrowserRefusalCode.InvalidRequest],
  ["timeout", "uncertain", BrowserUncertainCode.MutationOutcomeUnknown], ["outcome_unknown", "uncertain", BrowserUncertainCode.MutationOutcomeUnknown], ["cancelled", "uncertain", BrowserUncertainCode.CancelledAfterDispatch],
];
test.each(expected)("result code %s maps to %s %s", (code, kind, target) => {
  expect(browserDriverResultToReceiptCode(code as never)).toEqual({ kind, code: target } as never);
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
test.each([
  ["observe request", golden.observe_request, BrowserObserveRequestWireSchema, browserObserveRequest],
  ["observation", golden.observation, BrowserObservationWireSchema, browserObservation],
  ["ok result with an observation", golden.result_with_observation, BrowserDriverResultWireSchema, browserDriverResult],
] as const)("%s parses and round-trips camel and snake", (_name, wire, schema, parse) => {
  expect(schema.safeParse(wire).success).toBe(true);
  expect(toWire(schema as never, (parse as (v: unknown) => unknown)(wire))).toEqual(wire);
});
test("an observation reads as camelCase", () => {
  expect(browserObservation(golden.observation)).toMatchObject({ changedLinesTruncated: false, network: { settled: false, pageErrors: ["TypeError: x is undefined"] } });
});
test("an ok result without an observation still parses", () => {
  expect(browserDriverResult(golden.results[0])).toEqual({ status: "ok", mutated: true });
});
const long = (n: number) => "x".repeat(n);
const entry = { url: "https://e.com/", method: "GET" };
const net = golden.observation.network;
test.each([
  ["observe unknown key", BrowserObserveRequestWireSchema, { ...golden.observe_request, extra: 1 }],
  ["settle over the cap", BrowserObserveRequestWireSchema, { ...golden.observe_request, settle_ms: BROWSER_OBSERVE_LIMITS.settleMs + 1 }],
  ["negative settle", BrowserObserveRequestWireSchema, { ...golden.observe_request, settle_ms: -1 }],
  ["observation unknown key", BrowserObservationWireSchema, { ...golden.observation, extra: 1 }],
  ["too many changed lines", BrowserObservationWireSchema, { ...golden.observation, changed_lines: Array(BROWSER_OBSERVE_LIMITS.changedLines + 1).fill("a") }],
  ["changed line too long", BrowserObservationWireSchema, { ...golden.observation, changed_lines: [long(BROWSER_OBSERVE_LIMITS.lineChars + 1)] }],
  ["too many pending", BrowserObservationWireSchema, { ...golden.observation, network: { ...net, pending: Array(BROWSER_OBSERVE_LIMITS.networkEntries + 1).fill(entry) } }],
  ["pending url too long", BrowserObservationWireSchema, { ...golden.observation, network: { ...net, pending: [{ ...entry, url: long(BROWSER_OBSERVE_LIMITS.urlChars + 1) }] } }],
  ["failed reason too long", BrowserObservationWireSchema, { ...golden.observation, network: { ...net, failed: [{ ...entry, reason: long(BROWSER_OBSERVE_LIMITS.reasonChars + 1) }] } }],
  ["too many page errors", BrowserObservationWireSchema, { ...golden.observation, network: { ...net, page_errors: Array(BROWSER_OBSERVE_LIMITS.pageErrors + 1).fill("e") } }],
  ["page error too long", BrowserObservationWireSchema, { ...golden.observation, network: { ...net, page_errors: [long(BROWSER_OBSERVE_LIMITS.pageErrorChars + 1)] } }],
  ["network unknown key", BrowserObservationWireSchema, { ...golden.observation, network: { ...net, extra: 1 } }],
  ["observation on a refused result", BrowserDriverResultWireSchema, { status: "refused", code: "occluded", mutated: false, observation: golden.observation }],
  ["observation on an uncertain result", BrowserDriverResultWireSchema, { status: "uncertain", code: "timeout", mutated: true, observation: golden.observation }],
])("rejects %s", (_name, schema, value) => {
  expect(schema.safeParse(value).success).toBe(false);
});
