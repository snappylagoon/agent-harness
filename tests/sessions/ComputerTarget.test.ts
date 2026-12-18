import { expect, test } from "bun:test";
import { COMPUTER_CONTROLLER_LIMITS, type ComputerActionReceipt } from "@agent-harness/core";
import { computerCaptureId, computerGrantLiveness, computerLeaseExpiresAt, nextComputerAction, nextComputerCapture, nextComputerTarget, observedComputerTarget, type ComputerActionState, type ComputerTargetEvent, type ComputerTargetState } from "@agent-harness/sessions";

const identity = { tenant: "t", sessionId: "s", targetId: "g", controllerInstanceId: "c", controllerEpoch: 1, leaseEpoch: 1, grantId: "gr", expiresAt: 9 };
const snapshotReceipt = { identity, actionId: "a", kind: "snapshot", targetEpoch: 4, snapshotId: "s1", nodes: [], truncated: false } as const satisfies ComputerActionReceipt;
const actedReceipt = { identity, actionId: "a", kind: "acted", targetEpoch: 5 } as const satisfies ComputerActionReceipt;
const attachedReceipt = { identity, actionId: "a", kind: "attached", targetEpoch: 1, window: { windowId: "w", processId: 7, processCreationTime: 100 }, title: "Notepad" } as const satisfies ComputerActionReceipt;
const appsReceipt = { identity, actionId: "a", kind: "apps", apps: [] } as const satisfies ComputerActionReceipt;

const observation = (snapshot = false) => ({ target: { targetEpoch: 3, windowTitle: "Notepad" }, snapshot: snapshot ? snapshotReceipt : null });
const ready: ComputerTargetState = { phase: "ready", observation: observation(true) };
const busy: ComputerTargetState = { phase: "busy", actionId: "a", prior: observation(true) };
const busyFirst: ComputerTargetState = { phase: "busy", actionId: "a", prior: null };
const uncertain: ComputerTargetState = { phase: "uncertain", target: null };
const waiting = (reason: "user_takeover" | "elevated_window"): ComputerTargetState => ({ phase: "awaiting_person", reason, prior: observation(true) });
const waitingFirst: ComputerTargetState = { phase: "awaiting_person", reason: "user_takeover", prior: null };
const closed: ComputerTargetState = { phase: "closed", reason: "closed" };
const takeover: ComputerTargetEvent = { kind: "takeover_detected" };
const elevated: ComputerTargetEvent = { kind: "elevated_window_focused" };
const resumed: ComputerTargetEvent = { kind: "person_resumed" };

test.each<[string, ComputerTargetState, ComputerTargetEvent, ComputerTargetState]>([
  ["ready + action_prepared -> busy keeps the observation", ready, { kind: "action_prepared", actionId: "a" }, busy],
  ["busy + snapshot receipt -> ready with the new snapshot", busy, { kind: "receipt_ok", receipt: snapshotReceipt }, { phase: "ready", observation: { target: { targetEpoch: 4, windowTitle: "Notepad" }, snapshot: snapshotReceipt } }],
  ["busy + acted receipt -> ready, snapshot dropped", busy, { kind: "receipt_ok", receipt: actedReceipt }, { phase: "ready", observation: { target: { targetEpoch: 5, windowTitle: "Notepad" }, snapshot: null } }],
  ["busy + attached receipt -> ready with the window title", busyFirst, { kind: "receipt_ok", receipt: attachedReceipt }, { phase: "ready", observation: { target: { targetEpoch: 1, windowTitle: "Notepad" }, snapshot: null } }],
  ["busy without any target + apps receipt -> uncertain", busyFirst, { kind: "receipt_ok", receipt: appsReceipt }, uncertain],
  ["busy + fault after dispatch -> uncertain (never replayed)", busy, { kind: "fault_after_dispatch" }, { phase: "uncertain", target: { targetEpoch: 3, windowTitle: "Notepad" } }],
  ["ready + takeover -> awaiting_person(user_takeover)", ready, takeover, waiting("user_takeover")],
  ["busy + takeover -> awaiting_person keeps the prior", busy, takeover, waiting("user_takeover")],
  ["busy without prior + takeover -> awaiting_person without prior", busyFirst, takeover, waitingFirst],
  ["ready + elevated window -> awaiting_person(elevated_window)", ready, elevated, waiting("elevated_window")],
  ["busy + elevated window -> awaiting_person(elevated_window)", busy, elevated, waiting("elevated_window")],
  ["awaiting_person + resume -> ready, snapshot dropped", waiting("user_takeover"), resumed, { phase: "ready", observation: observation(false) }],
  ["resume without a prior observation -> uncertain", waitingFirst, resumed, uncertain],
  ["awaiting_person + cancel -> closed", waiting("elevated_window"), { kind: "cancel" }, { phase: "closed", reason: "cancelled" }],
  ["closed event closes a live target", busy, { kind: "closed", reason: "revoked" }, { phase: "closed", reason: "revoked" }],
  ["closed event closes uncertain", uncertain, { kind: "closed", reason: "revoked" }, { phase: "closed", reason: "revoked" }],
  // stale, duplicate and absorbing
  ["duplicate takeover is inert", waiting("user_takeover"), takeover, waiting("user_takeover")],
  ["elevated report while waiting is inert", waiting("user_takeover"), elevated, waiting("user_takeover")],
  ["takeover for an older epoch is stale", ready, { kind: "takeover_detected", targetEpoch: 2 }, ready],
  ["elevated report for an older epoch is stale", busy, { kind: "elevated_window_focused", targetEpoch: 2 }, busy],
  ["takeover for the current epoch applies", ready, { kind: "takeover_detected", targetEpoch: 3 }, waiting("user_takeover")],
  ["resume on ready is a late duplicate", ready, resumed, ready],
  ["resume on busy is inert", busy, resumed, busy],
  ["cancel on ready is inert", ready, { kind: "cancel" }, ready],
  ["action_prepared on busy is inert", busy, { kind: "action_prepared", actionId: "b" }, busy],
  ["action_prepared while waiting is inert", waiting("user_takeover"), { kind: "action_prepared", actionId: "b" }, waiting("user_takeover")],
  ["receipt on ready is inert", ready, { kind: "receipt_ok", receipt: snapshotReceipt }, ready],
  ["fault on ready is inert", ready, { kind: "fault_after_dispatch" }, ready],
  ["takeover on uncertain is inert", uncertain, takeover, uncertain],
  ["resume on uncertain is inert", uncertain, resumed, uncertain],
  ["action_prepared on uncertain is inert", uncertain, { kind: "action_prepared", actionId: "b" }, uncertain],
  ["closed absorbs a takeover", closed, takeover, closed],
  ["closed absorbs a resume", closed, resumed, closed],
  ["closed absorbs another close reason", closed, { kind: "closed", reason: "x" }, closed],
])("nextComputerTarget: %s", (_name, state, event, expected) => {
  expect(nextComputerTarget(state, event)).toEqual(expected);
});

test.each<[string, ComputerTargetState, number | null]>([
  ["ready", ready, 3], ["busy", busy, 3], ["waiting", waiting("user_takeover"), 3], ["waiting without prior", waitingFirst, null],
  ["busy without prior", busyFirst, null], ["uncertain", { phase: "uncertain", target: { targetEpoch: 6 } }, 6], ["uncertain without target", uncertain, null], ["closed", closed, null],
])("observedComputerTarget: %s", (_name, state, epoch) => {
  expect(observedComputerTarget(state)?.targetEpoch ?? null).toBe(epoch);
});

const window = { windowId: "w", processId: 7, processCreationTime: 100 };
const grant = { window, expiresAt: 1000, state: { phase: "approved" } as const };
test.each<[string, Parameters<typeof computerGrantLiveness>, ReturnType<typeof computerGrantLiveness>]>([
  ["live", [grant, 999, window], "live"],
  ["revoked wins over everything", [{ ...grant, state: { phase: "revoked" } }, 5000, null], "revoked"],
  ["expired exactly at the boundary", [grant, 1000, window], "expired"],
  ["expired wins over a gone window", [grant, 1001, null], "expired"],
  ["window gone", [grant, 10, null], "window_gone"],
  ["another window id is gone", [grant, 10, { ...window, windowId: "x" }], "window_gone"],
  ["same pid with another creation time is another process", [grant, 10, { ...window, processCreationTime: 101 }], "identity_changed"],
  ["another pid is another process", [grant, 10, { ...window, processId: 8 }], "identity_changed"],
])("computerGrantLiveness: %s", (_name, args, expected) => {
  expect(computerGrantLiveness(...args)).toBe(expected);
});

test("the lease is 10 minutes from the call", () => {
  expect(COMPUTER_CONTROLLER_LIMITS.leaseDurationMs).toBe(600_000);
  expect(computerLeaseExpiresAt(1000)).toBe(601_000);
});

const screenshotReceipt = { identity, actionId: "a", kind: "screenshot", targetEpoch: 3, capture: { artifactId: "x", sha256: "0".repeat(64), bytes: 1, width: 1, height: 1, mediaType: "image/png" } } as const satisfies ComputerActionReceipt;
test.each<[string, ComputerActionState, Parameters<typeof nextComputerAction>[1], ComputerActionState]>([
  ["claim a queued action", { phase: "queued" }, { kind: "claim" }, { phase: "claimed" }],
  ["a second claim is inert", { phase: "claimed" }, { kind: "claim" }, { phase: "claimed" }],
  ["a receipt ends a claimed action", { phase: "claimed" }, { kind: "receipt", receipt: actedReceipt }, { phase: "terminal", receipt: actedReceipt }],
  ["a screenshot receipt waits for its bytes", { phase: "claimed" }, { kind: "receipt", receipt: screenshotReceipt }, { phase: "capture_pending", receipt: screenshotReceipt }],
  ["the committed capture ends the action", { phase: "capture_pending", receipt: screenshotReceipt }, { kind: "capture_committed" }, { phase: "terminal", receipt: screenshotReceipt }],
  ["a receipt for a queued action is early and inert", { phase: "queued" }, { kind: "receipt", receipt: actedReceipt }, { phase: "queued" }],
  ["a late receipt on a terminal action is inert", { phase: "terminal", receipt: actedReceipt }, { kind: "receipt", receipt: snapshotReceipt }, { phase: "terminal", receipt: actedReceipt }],
])("nextComputerAction: %s", (_name, state, event, expected) => {
  expect(nextComputerAction(state, event)).toEqual(expected);
});

test("nextComputerCapture: stage, store, commit; duplicates and late events are inert", () => {
  const staged = nextComputerCapture({ phase: "awaiting_bytes" }, { kind: "stage", dataBase64: "AA" });
  const stored = nextComputerCapture(staged, { kind: "store", blobKey: "k" });
  const ready = nextComputerCapture(stored, { kind: "commit" });
  expect(ready).toEqual({ phase: "ready", blobKey: "k" });
  expect(nextComputerCapture(ready, { kind: "stage", dataBase64: "BB" })).toBe(ready);
  expect(nextComputerCapture(ready, { kind: "discard" })).toBe(ready);
  expect(computerCaptureId("a")).toBe("cc_a");
});
