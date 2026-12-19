import { expect, test } from "bun:test";
import { COMPUTER_CONTROLLER_LIMITS, ComputerActionReceiptWireSchema, ComputerCapabilityFlagsWireSchema, ComputerControllerRequestWireSchema, ComputerRefusalCode, ComputerTargetReason, computerActionReceipt, computerCapabilityFlags, computerControllerIdentityMatches, computerControllerRequest, type ComputerAction, type ComputerActionReceipt, type ComputerControllerRequest } from "@agent-harness/protocol/ComputerAutomation";
import { toWire } from "@agent-harness/protocol";

const window = { windowId: "w1", processId: 42, processCreationTime: 1_700_000_000_000 };
const request = (mode: "observe" | "drive" = "drive", screenshots = true): ComputerControllerRequest => ({ identity: { tenant: "default", sessionId: "s", targetId: "t", controllerInstanceId: "controller", controllerEpoch: 1, leaseEpoch: 1, grantId: "g", expiresAt: 10000 }, actionId: "a", deadlineAt: 9000, authority: { mode, screenshots, window }, action: { kind: "snapshot", expectedTargetEpoch: 1, maxNodes: 10, maxTextChars: 1000 } });
const wireRequest = (value: unknown) => toWire(ComputerControllerRequestWireSchema, value) as { action: object };

test("request detaches and freezes the trusted authority", () => {
  const original = request(); const detached = computerControllerRequest(original);
  expect(detached).toEqual(original);
  expect(detached).not.toBe(original);
  expect(Object.isFrozen(detached.identity)).toBe(true);
  expect(Object.isFrozen(detached.authority.window)).toBe(true);
});
test.each(["script", "selector", "endpoint", "path", "coordinates", "profile", "x"])("model-shaped %s cannot expand the action contract", field => {
  const wire = wireRequest(request());
  expect(ComputerControllerRequestWireSchema.safeParse({ ...wire, action: { ...wire.action, [field]: "forbidden" } }).success).toBe(false);
});
test.each([0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1])("epoch %s is never admitted", controllerEpoch => {
  expect(() => computerControllerRequest({ ...request(), identity: { ...request().identity, controllerEpoch } })).toThrow();
});
test("the deadline cannot pass the authority expiry", () => {
  expect(() => computerControllerRequest({ ...request(), deadlineAt: 10001 })).toThrow();
});
test.each(Object.keys(request().identity) as (keyof ComputerControllerRequest["identity"])[])("identity field %s participates in receipt fencing", field => {
  const original = request().identity;
  expect(computerControllerIdentityMatches(original, { ...original, [field]: typeof original[field] === "number" ? Number(original[field]) + 1 : `${original[field]}-changed` })).toBe(false);
});
test("an equal identity matches", () => {
  expect(computerControllerIdentityMatches(request().identity, { ...request().identity })).toBe(true);
});
test.each<[string, ComputerAction]>([
  ["click", { kind: "click", expectedTargetEpoch: 1, snapshotId: "s", elementRef: "e" }],
  ["type", { kind: "type", expectedTargetEpoch: 1, snapshotId: "s", elementRef: "e", text: "hi" }],
  ["key", { kind: "key", expectedTargetEpoch: 1, key: "Enter" }],
  ["attach drive", { kind: "attach", windowId: "w1", mode: "drive" }],
])("an observe grant refuses %s and a drive grant admits it", (_name, action) => {
  expect(() => computerControllerRequest({ ...request("observe"), action })).toThrow();
  expect(computerControllerRequest({ ...request("drive"), action }).action.kind).toBe(action.kind);
});
test.each<[string, ComputerAction]>([
  ["apps", { kind: "apps" }],
  ["snapshot", { kind: "snapshot", expectedTargetEpoch: 1, maxNodes: 1, maxTextChars: 1 }],
  ["attach observe", { kind: "attach", windowId: "w1", mode: "observe" }],
  ["close", { kind: "close", expectedTargetEpoch: 1 }],
])("an observe grant admits %s", (_name, action) => {
  expect(computerControllerRequest({ ...request("observe"), action }).action.kind).toBe(action.kind);
});
test.each([true, false])("a screenshot is admitted whatever the pixel consent flag (%p) says: the flag gates only the model", (flag) => {
  const action = { kind: "screenshot", expectedTargetEpoch: 1 };
  expect(computerControllerRequest({ ...request("drive", flag), action }).action.kind).toBe("screenshot");
});
test("typed text is bounded", () => {
  const action = { kind: "type", expectedTargetEpoch: 1, snapshotId: "s", elementRef: "e", text: "x".repeat(COMPUTER_CONTROLLER_LIMITS.typeChars + 1) };
  expect(() => computerControllerRequest({ ...request(), action })).toThrow();
});

const base = { identity: request().identity, actionId: "a" };
const capture = { artifactId: "cap1", sha256: "a".repeat(64), bytes: 10, width: 4, height: 4, mediaType: "image/png" };
test.each([
  ["apps", { kind: "apps", apps: [{ windowId: "w1", processId: 42, title: "Notes", processName: "notepad.exe" }] }],
  ["apps with displays", { kind: "apps", apps: [{ windowId: "w1", processId: 42, processCreationTime: 100, displayId: 2, title: "Notes", processName: "notepad.exe" }], displays: [{ displayId: 1, index: 1, x: 0, y: 0, width: 1920, height: 1080, isPrimary: true }, { displayId: 2, index: 2, x: -1920, y: 0, width: 1920, height: 1080, isPrimary: false }] }],
  ["attached", { kind: "attached", targetEpoch: 1, window, title: "Notes" }],
  ["snapshot", { kind: "snapshot", targetEpoch: 1, snapshotId: "snap", nodes: [{ elementRef: "n1", role: "button", name: "OK" }, { elementRef: "n2", role: "textbox", name: "Name", value: "x" }], truncated: false }],
  ["acted", { kind: "acted", targetEpoch: 2 }],
  ["screenshot", { kind: "screenshot", targetEpoch: 1, capture }],
  ["closed", { kind: "closed" }],
  ["refused", { kind: "refused", code: "mode_observe_only" }],
  ["uncertain", { kind: "uncertain", code: "mutation_outcome_unknown" }],
])("receipt %s round trips", (_name, body) => {
  const value = { ...base, ...body };
  expect(computerActionReceipt(value)).toEqual(value as ComputerActionReceipt);
});
test.each([
  ["a coordinate field", { kind: "acted", targetEpoch: 1, x: 3 }],
  ["an unknown refusal code", { kind: "refused", code: "nope" }],
  ["a stale-page code of the browser", { kind: "refused", code: "stale_page" }],
])("receipt with %s is rejected", (_name, body) => {
  expect(ComputerActionReceiptWireSchema.safeParse(toWire(ComputerActionReceiptWireSchema, { ...base, ...body })).success).toBe(false);
});
test("the apps list is bounded", () => {
  const apps = Array.from({ length: COMPUTER_CONTROLLER_LIMITS.appsListed + 1 }, (_, i) => ({ windowId: `w${i}`, processId: 1, title: "t", processName: "p" }));
  expect(() => computerActionReceipt({ ...base, kind: "apps", apps })).toThrow();
});
test("snapshot text is bounded", () => {
  const nodes = Array.from({ length: 11 }, (_, i) => ({ elementRef: `n${i}`, role: "text", name: "x".repeat(2000) }));
  expect(() => computerActionReceipt({ ...base, kind: "snapshot", targetEpoch: 1, snapshotId: "s", nodes, truncated: false })).toThrow();
});
test("refusal codes are the agreed set", () => {
  expect(Object.values(ComputerRefusalCode).sort()).toEqual(["authority_unavailable", "awaiting_person", "busy", "cancelled_before_dispatch", "capture_unavailable", "elevated_window", "expired", "gate_denied", "invalid_request", "lease_revoked", "mode_observe_only", "native_unavailable", "not_actionable", "not_stable", "occluded", "password_field", "profile_refused", "secure_input", "stale_element", "stale_snapshot", "stale_target", "unsupported_target"]);
});
test("target reasons include the reserved login_wall", () => {
  expect(Object.values(ComputerTargetReason)).toEqual(["user_takeover", "elevated_window", "secure_input", "login_wall"]);
});
test("capability flags round trip and reject a missing flag", () => {
  const flags = { snapshot: true, click: true, type: true, key: true, screenshot: false, elevatedDetection: true, takeoverDetection: true };
  expect(computerCapabilityFlags(flags)).toEqual(flags);
  expect(ComputerCapabilityFlagsWireSchema.safeParse({ snapshot: true }).success).toBe(false);
});
