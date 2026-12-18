import { describe, expect, test } from "bun:test";

import { CardState, CommunityGate, FlowKind, FlowPhase, IDLE_FLOW, cardActions, flowReducer, isIsolatedCapability, repoLink } from "@agent-harness/app/features/settings/CommunityBrowse";
import type { Approval, FlowEvent, FlowState, FlowTarget } from "@agent-harness/app/features/settings/CommunityBrowse";

// The pure part of Browse: which buttons a card shows, and the phases of the install dialog.

// what the host lists for each state (`communityActions` of the host)
const HOST_ACTIONS: Record<CardState, string[]> = {
  available: ["install"],
  downloading: [],
  awaiting_approval: ["approve", "decline"],
  installed_disabled: ["enable", "remove"],
  enabled: ["disable", "remove"],
  update_available: ["update", "disable", "remove"],
  removing: [],
  failed: ["retry"],
};

describe("cardActions", () => {
  const cases: [CardState, string[], string[]][] = [
    // state, buttons when the gate is allowed, the ones of them that are off when it is restricted
    [CardState.Available, ["install"], ["install"]],
    [CardState.Downloading, [], []],
    [CardState.AwaitingApproval, ["approve", "decline"], ["approve"]],
    [CardState.InstalledDisabled, ["enable", "remove"], ["enable"]],
    [CardState.Enabled, ["disable", "remove"], []],
    [CardState.UpdateAvailable, ["update", "disable", "remove"], ["update"]],
    [CardState.Removing, [], []],
    [CardState.Failed, ["retry"], ["retry"]],
  ];
  test.each(cases)("%s shows %j; restricted switches off %j", (state, buttons, off) => {
    const entry = { state, actions: HOST_ACTIONS[state] };
    const allowed = cardActions(entry, CommunityGate.Allowed);
    expect(allowed.map((action) => action.button)).toEqual(buttons);
    expect(allowed.every((action) => action.disabledReason === null)).toBe(true);
    const restricted = cardActions(entry, CommunityGate.Restricted);
    expect(restricted.filter((action) => action.disabledReason !== null).map((action) => action.button)).toEqual(off);
    expect(restricted.map((action) => action.button)).toEqual(buttons);
  });

  test("a button that is in the table but not in the host's actions is not shown", () => {
    expect(cardActions({ state: CardState.Enabled, actions: ["remove"] }, CommunityGate.Allowed).map((action) => action.button)).toEqual(["remove"]);
  });

  test("a button that the host lists but the state does not allow is not shown", () => {
    expect(cardActions({ state: CardState.Available, actions: ["install", "remove"] }, CommunityGate.Allowed).map((action) => action.button)).toEqual(["install"]);
  });
});

describe("flowReducer", () => {
  const entry: FlowTarget = { kind: FlowKind.Install, id: "acme-timer" };
  const url: FlowTarget = { kind: FlowKind.Url, url: "https://github.com/acme/clock" };
  const approval: Approval = { version: "1.0.0", repo: "github:acme/clock", sha256: "ab".repeat(32), capabilities: ["contribute_tools"], hashChanged: false, capabilitiesChanged: false };
  const run = (events: readonly FlowEvent[], from: FlowState = IDLE_FLOW): FlowState => events.reduce(flowReducer, from);

  test("a catalogue entry goes inspecting, needs_trust, installing, done", () => {
    const steps: [FlowEvent, FlowPhase][] = [
      [{ type: "open", target: entry, request: 1 }, FlowPhase.Inspecting],
      [{ type: "inspected", request: 1, approval }, FlowPhase.NeedsTrust],
      [{ type: "approve", request: 1 }, FlowPhase.Installing],
      [{ type: "installed", request: 1, message: "Installed." }, FlowPhase.Done],
      [{ type: "close" }, FlowPhase.Idle],
    ];
    let state: FlowState = IDLE_FLOW;
    for (const [event, phase] of steps) {
      state = flowReducer(state, event);
      expect(state.phase).toBe(phase);
    }
  });

  test("a URL waits at the second warning until the person confirms", () => {
    const warned = run([{ type: "open", target: url, request: 1 }]);
    expect(warned.phase).toBe(FlowPhase.Warning);
    expect(flowReducer(warned, { type: "inspected", request: 1, approval }).phase).toBe(FlowPhase.Warning);
    expect(flowReducer(warned, { type: "confirm_warning", request: 1 }).phase).toBe(FlowPhase.Inspecting);
    expect(flowReducer(warned, { type: "close" }).phase).toBe(FlowPhase.Idle);
  });

  test("a failure ends the run from inspecting and from installing", () => {
    expect(run([{ type: "open", target: entry, request: 1 }, { type: "failed", request: 1, message: "no" }])).toMatchObject({ phase: FlowPhase.Failed, message: "no" });
    expect(
      run([{ type: "open", target: entry, request: 1 }, { type: "inspected", request: 1, approval }, { type: "approve", request: 1 }, { type: "failed", request: 1, message: "no" }]),
    ).toMatchObject({ phase: FlowPhase.Failed, message: "no" });
  });

  test("an answer of an older request is ignored", () => {
    const inspecting = run([{ type: "open", target: entry, request: 2 }]);
    expect(flowReducer(inspecting, { type: "inspected", request: 1, approval })).toBe(inspecting);
    expect(flowReducer(inspecting, { type: "failed", request: 1, message: "late" })).toBe(inspecting);
  });

  test("an answer that comes after the dialog closed is ignored", () => {
    const closed = run([{ type: "open", target: entry, request: 1 }, { type: "failed", request: 1, message: "no" }, { type: "close" }]);
    expect(flowReducer(closed, { type: "installed", request: 1, message: "late" })).toBe(closed);
  });

  test("approve needs the approval screen, and a running step cannot be closed", () => {
    const inspecting = run([{ type: "open", target: entry, request: 1 }]);
    expect(flowReducer(inspecting, { type: "approve", request: 1 })).toBe(inspecting);
    expect(flowReducer(inspecting, { type: "close" })).toBe(inspecting);
  });

  test("a second open while the dialog is busy is ignored", () => {
    const inspecting = run([{ type: "open", target: entry, request: 1 }]);
    expect(flowReducer(inspecting, { type: "open", target: url, request: 2 })).toBe(inspecting);
  });
});

describe("capabilities and links", () => {
  test.each([
    ["native:sqlite", true],
    ["fs:/work:read", true],
    ["network:api.example.com", true],
    ["contribute_tools", false],
    ["data:notes", false],
  ])("%s is refused until worker isolation exists: %p", (capability, isolated) => {
    expect(isIsolatedCapability(capability)).toBe(isolated);
  });

  test.each([
    ["github:acme/clock", "https://github.com/acme/clock"],
    ["https://github.com/acme/clock", "https://github.com/acme/clock"],
    ["not a repo", null],
  ])("repoLink of %s", (repo, link) => {
    expect(repoLink(repo)).toBe(link);
  });
});
