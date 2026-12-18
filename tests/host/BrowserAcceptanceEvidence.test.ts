import { expect, test } from "bun:test";
import { AiCallerSchema } from "@agent-harness/core";
import { AiToolCallSchema, AiToolCallState } from "@agent-harness/agent/tools";
import type { BrowserActionRecord, SessionToolCall } from "@agent-harness/sessions";
import { browserCaptureId, defaultContentHash } from "@agent-harness/sessions/services";
import { browserControllerRequest, type BrowserActionReceipt } from "@agent-harness/protocol/BrowserAutomation";
import { browserActionToolView } from "@agent-harness/plugin-browser-tools";
import { browserModelEvidence } from "../fixtures/browser-acceptance/Evidence";

const turnId = "synthetic_turn", sessionId = "synthetic_session", caller = AiCallerSchema.parse({ id: "synthetic_owner" });
/** Local candidate records exercise the verifier only: no model, executor, native ACK or durable receipt is produced. */
function fixture() {
  const identity = { tenant: "default", sessionId, paneId: "pane", instanceId: "instance", controllerInstanceId: "controller", controllerEpoch: 1, leaseEpoch: 1, grantId: "grant", expiresAt: Date.now() + 60000 };
  const actions: BrowserActionRecord[] = [1, 2, 3].map(step => {
    const id = `action_${step}`, request = browserControllerRequest({ identity, actionId: id, cleanupOperationId: "cleanup", deadlineAt: Date.now() + 30000, authority: { navigation: { kind: "approved_origins", origins: ["https://example.com"] }, screenshots: true }, action: step === 3 ? { kind: "screenshot", expectedPageEpoch: 1, documentId: "document" } : { kind: "snapshot", expectedPageEpoch: 1, maxNodes: 10, maxTextChars: 1000 } });
    const receipt: BrowserActionReceipt = step === 3 ? { kind: "screenshot", identity, actionId: id, pageEpoch: 1, documentId: "document", capture: { artifactId: "png", sha256: "a".repeat(64), bytes: 68, width: 1, height: 1, mediaType: "image/png" } } : { kind: "snapshot", identity, actionId: id, pageEpoch: 1, documentId: "document", snapshotId: `snapshot_${step}`, nodes: [{ elementRef: `ref_${step}`, role: "status", name: step === 1 ? "FAIL: expected orca" : "PASS: orca" }], truncated: false };
    return { kind: "action", id, tenant: "default", sessionId, callerId: caller.id, requestId: defaultContentHash({ turnId, callId: `synthetic-private-call-${step}` }), revision: 1, createdAt: step, updatedAt: step, caller, pageId: "page", requestHash: defaultContentHash({ step }), request, state: { phase: "terminal", receipt } };
  });
  const capture = { id: browserCaptureId(actions[2]!.id), sha256: "a".repeat(64), bytes: 68, width: 1, height: 1, mediaType: "image/png" };
  function call(step: number, name: string, output: string): SessionToolCall {
    const callId = `synthetic-private-call-${step}`, toolUseId = `synthetic-private-use-${step}`;
    const call = AiToolCallSchema.parse({ callId, toolUseId, step, name, input: { text: "synthetic-private-input" }, state: AiToolCallState.Succeeded, sourceMessageId: "message", sourceContentIndex: 0, result: { toolUseId, output } });
    return { turnId, callId, toolUseId, state: call.state, deadline: null, call, repairOf: null, parkedToken: null };
  }
  const calls = actions.map((action, index) => call(index + 1, `browser_${action.request.action.kind}`, JSON.stringify(browserActionToolView(action))));
  calls.push(call(4, "browser_capture_get", JSON.stringify({ capture_id: capture.id, sha256: capture.sha256, bytes: capture.bytes, width: capture.width, height: capture.height, media_type: capture.mediaType })));
  return { calls, actions, capture };
}
test("verifier correlates ordered native candidate results with the exact trusted model call keys and captured manifest", () => {
  const f = fixture(), proof = browserModelEvidence(turnId, f.calls, f.actions, [f.capture]);
  expect(proof).toMatchObject({ action_tool_correlation: true, orphan_action_count: 0, observed_failure: true, observed_pass_after_failure: true, capture_manifest_inspected_after_pass: true });
  expect(JSON.stringify(proof)).not.toContain("synthetic-private"); expect(JSON.stringify(proof)).not.toContain("FAIL: expected orca");
});
test.each(["request_key", "result_projection"] as const)("verifier refuses detached %s evidence even when action kinds match", boundary => {
  const f = fixture();
  if (boundary === "request_key") f.actions[0] = { ...f.actions[0]!, requestId: "unrelated_request" };
  else f.calls[0] = { ...f.calls[0]!, call: { ...f.calls[0]!.call, result: { ...f.calls[0]!.call.result!, output: "{}" } } };
  expect(browserModelEvidence(turnId, f.calls, f.actions, [f.capture]).action_tool_correlation).toBe(false);
});
test("a pass before the observed failure is not accepted as a model correction", () => {
  const f = fixture(); f.calls[1] = { ...f.calls[1]!, call: { ...f.calls[1]!.call, step: 0 } };
  expect(browserModelEvidence(turnId, f.calls, f.actions, [f.capture]).observed_pass_after_failure).toBe(false);
});
test("a capture lookup with the wrong actual stored hash does not prove artifact inspection", () => {
  const f = fixture(); expect(browserModelEvidence(turnId, f.calls, f.actions, [{ ...f.capture, sha256: "b".repeat(64) }]).capture_manifest_inspected_after_pass).toBe(false);
});
