import type { IComputerActionView } from "@agent-harness/kernel";
import { fenceScreenResult, stableNonce } from "./Fence";
import type { SecretRedactor } from "./Fence";

/** The receipt of a terminal computer action, as the sessions journal records it (the port hands it over structurally). */
type Receipt =
  | { kind: "apps"; apps: readonly { windowId: string; title: string; processName: string; displayId?: number }[]; displays?: readonly { displayId: number; index: number; x: number; y: number; width: number; height: number; isPrimary: boolean }[] }
  | { kind: "attached"; targetEpoch: number; title: string }
  | { kind: "snapshot"; targetEpoch: number; snapshotId: string; nodes: readonly { elementRef: string; role: string; name: string; value?: string }[]; truncated: boolean }
  | { kind: "acted"; targetEpoch: number }
  | { kind: "screenshot"; targetEpoch: number; capture: { sha256: string; bytes: number; width: number; height: number; mediaType: string } }
  | { kind: "closed" }
  | { kind: "refused"; code: string }
  | { kind: "uncertain"; code: string };

/** The capture id of a screenshot action (the journal's rule: `cc_` and the action id). A manifest only: the pixels never go to the model here. */
const computerCaptureId = (actionId: string): string => `cc_${actionId}`;

/** The fixed note of an uncertain receipt: the action may have happened. */
const UNCERTAIN_NOTE = "The action may have happened. Take a fresh snapshot to check; never replay it.";

/** What the model sees of one action. Deliberately excludes the controller identity, the input text, the process id and any private path. */
export function computerActionToolView(action: IComputerActionView, secrets?: SecretRedactor) {
  return fenceScreenResult(rawView(action), { nonce: stableNonce(action.id), ...(secrets ? { secrets } : {}) });
}
function rawView(action: IComputerActionView) {
  const base = { action_id: action.id, ...(action.targetId === undefined ? {} : { target_id: action.targetId }) };
  if (action.state.phase !== "terminal" || action.state.receipt === undefined) return { ...base, state: action.state.phase };
  const receipt = action.state.receipt as unknown as Receipt;
  switch (receipt.kind) {
    case "apps": return {
      ...base,
      outcome: receipt.kind,
      apps: receipt.apps.map(app => ({ window_id: app.windowId, title: app.title, process_name: app.processName, ...(app.displayId === undefined ? {} : { display_id: app.displayId }) })),
      ...(receipt.displays === undefined ? {} : { displays: receipt.displays.map(d => ({ display_id: d.displayId, index: d.index, x: d.x, y: d.y, width: d.width, height: d.height, is_primary: d.isPrimary })) }),
    };
    case "attached": return { ...base, outcome: receipt.kind, target_epoch: receipt.targetEpoch, title: receipt.title };
    case "snapshot": return { ...base, outcome: receipt.kind, target_epoch: receipt.targetEpoch, snapshot_id: receipt.snapshotId, nodes: receipt.nodes.map(node => ({ element_ref: node.elementRef, role: node.role, name: node.name, ...(node.value === undefined ? {} : { value: node.value }) })), truncated: receipt.truncated };
    case "acted": return { ...base, outcome: receipt.kind, target_epoch: receipt.targetEpoch };
    case "screenshot": return { ...base, outcome: receipt.kind, capture_id: computerCaptureId(action.id), sha256: receipt.capture.sha256, bytes: receipt.capture.bytes, width: receipt.capture.width, height: receipt.capture.height, media_type: receipt.capture.mediaType };
    case "closed": return { ...base, outcome: receipt.kind };
    case "refused": return { ...base, outcome: receipt.kind, code: receipt.code };
    case "uncertain": return { ...base, outcome: receipt.kind, code: receipt.code, note: UNCERTAIN_NOTE };
  }
}
