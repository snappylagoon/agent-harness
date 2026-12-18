import { AiToolCallState } from "@agent-harness/agent/tools";
import type { BrowserActionRecord, SessionToolCall } from "@agent-harness/sessions";
import { defaultContentHash } from "@agent-harness/sessions/services";
import { browserActionToolView, browserToolDescriptions } from "@agent-harness/plugin-browser-tools";
import { automationCatalogueDescriptions } from "@agent-harness/host/automation/CatalogueTools";

type Capture = { id: string; sha256: string; bytes: number; width: number; height: number; mediaType: string };
const names = new Set([...Object.keys(browserToolDescriptions), ...Object.keys(automationCatalogueDescriptions)]);
const parsed = (call: SessionToolCall): Record<string, unknown> | null => {
  if (call.call.state !== AiToolCallState.Succeeded || !call.call.result || call.call.result.isError) return null;
  try { const result: unknown = JSON.parse(call.call.result.output); return result !== null && typeof result === "object" && !Array.isArray(result) ? result as Record<string, unknown> : null; } catch { return null; }
};
/** Proves persisted native receipts actually reached this model turn through trusted call-ID request keys. No input/result text is exported. */
export function browserModelEvidence(turnId: string, calls: readonly SessionToolCall[], actions: readonly BrowserActionRecord[], captures: readonly Capture[]) {
  const ordered = [...calls].sort((a, b) => a.call.step - b.call.step || a.call.sourceContentIndex - b.call.sourceContentIndex || a.callId.localeCompare(b.callId));
  const byRequest = new Map(actions.map(action => [action.requestId, action]));
  const correlated = ordered.map((call, index) => {
    const action = byRequest.get(defaultContentHash({ turnId, callId: call.callId })), output = parsed(call);
    const matched = action !== undefined && call.call.name === `browser_${action.request.action.kind}` && action.state.phase === "terminal" && output !== null && call.call.result!.output === JSON.stringify(browserActionToolView(action));
    return { call, index, action: matched ? action : null, output };
  });
  const matchedIds = new Set(correlated.flatMap(value => value.action ? [value.action.id] : []));
  const failureAt = correlated.findIndex(value => value.action?.state.phase === "terminal" && value.action.state.receipt.kind === "snapshot" && value.action.state.receipt.nodes.some(node => node.name.includes("FAIL: expected orca")));
  const passAt = correlated.findIndex((value, index) => index > failureAt && failureAt >= 0 && value.action?.state.phase === "terminal" && value.action.state.receipt.kind === "snapshot" && value.action.state.receipt.nodes.some(node => node.name.includes("PASS: orca")));
  const inspected = captures.some(capture => {
    const screenshot = correlated.find(value => value.index > passAt && passAt >= 0 && value.action?.state.phase === "terminal" && value.action.state.receipt.kind === "screenshot" && value.output?.["capture_id"] === capture.id);
    return screenshot !== undefined && correlated.some(value => value.index > screenshot.index && value.call.call.name === "browser_capture_get" && value.output?.["capture_id"] === capture.id && value.output["sha256"] === capture.sha256 && value.output["bytes"] === capture.bytes && value.output["width"] === capture.width && value.output["height"] === capture.height && value.output["media_type"] === capture.mediaType);
  });
  return {
    action_tool_correlation: actions.length > 0 && matchedIds.size === actions.length,
    orphan_action_count: actions.length - matchedIds.size,
    observed_failure: failureAt >= 0, observed_pass_after_failure: passAt >= 0, capture_manifest_inspected_after_pass: inspected,
    tool_decision_count: calls.filter(call => call.call.decidedBy !== null).length,
    tool_receipts: correlated.map(value => ({ call_request_id: defaultContentHash({ turnId, callId: value.call.callId }), tool_use_id_sha256: defaultContentHash({ toolUseId: value.call.toolUseId }), step: value.call.call.step, name: names.has(value.call.call.name) ? value.call.call.name : "unregistered_tool", state: value.call.state, attempt: value.call.call.attempt, action_id: value.action?.id ?? null, outcome: value.action?.state.phase === "terminal" ? value.action.state.receipt.kind : null })),
  };
}
