import "@agent-harness/host/PluginBindings";
import { describe, expect, test } from "bun:test";

import { CommunityAction, CommunityEvent, CommunityFlow, CommunityState, communityActions, initialCommunityState, reduceCommunity } from "@agent-harness/plugin-marketplace/CommunityState";
import type { CommunityEventPayload, CommunityStateValue } from "@agent-harness/plugin-marketplace/CommunityState";

const S = CommunityState;
const E = CommunityEvent;
const ev = (event: CommunityEvent): CommunityEventPayload => (event === E.Fail ? { event, reason: "boom" } : ({ event } as CommunityEventPayload));

const available: CommunityStateValue = initialCommunityState;
const downloading: CommunityStateValue = { state: S.Downloading, flow: CommunityFlow.Install, enabled: false };
const awaiting: CommunityStateValue = { state: S.AwaitingApproval, flow: CommunityFlow.Install, enabled: false };
const disabled: CommunityStateValue = { state: S.InstalledDisabled };
const enabled: CommunityStateValue = { state: S.Enabled };
const updateOn: CommunityStateValue = { state: S.UpdateAvailable, enabled: true };
const updateOff: CommunityStateValue = { state: S.UpdateAvailable, enabled: false };
const removing: CommunityStateValue = { state: S.Removing };

describe("community state: legal transitions", () => {
  const table: readonly [string, CommunityStateValue, CommunityEvent, CommunityStateValue][] = [
    ["install", available, E.Install, downloading],
    ["downloaded", downloading, E.Downloaded, awaiting],
    ["approved install", awaiting, E.Approved, disabled],
    ["declined install", awaiting, E.Declined, available],
    ["enable", disabled, E.Enable, enabled],
    ["disable", enabled, E.Disable, disabled],
    ["update found when on", enabled, E.UpdateFound, updateOn],
    ["update found when off", disabled, E.UpdateFound, updateOff],
    ["update", updateOn, E.Update, { state: S.Downloading, flow: CommunityFlow.Update, enabled: true }],
    ["approved update keeps it on", { state: S.AwaitingApproval, flow: CommunityFlow.Update, enabled: true }, E.Approved, enabled],
    ["declined update", { state: S.AwaitingApproval, flow: CommunityFlow.Update, enabled: true }, E.Declined, updateOn],
    ["enable while an update waits", updateOff, E.Enable, updateOn],
    ["disable while an update waits", updateOn, E.Disable, updateOff],
    ["remove enabled", enabled, E.Remove, removing],
    ["remove disabled", disabled, E.Remove, removing],
    ["remove with an update", updateOn, E.Remove, removing],
    ["removed", removing, E.Removed, available],
  ];
  test.each(table)("%s", (_name, from, event, to) => {
    expect(reduceCommunity(from, ev(event))).toEqual(to);
  });
});

describe("community state: stale and illegal events change nothing", () => {
  const table: readonly [string, CommunityStateValue, CommunityEvent][] = [
    ["Downloaded after Remove", removing, E.Downloaded],
    ["Downloaded when available", available, E.Downloaded],
    ["Approved when not awaiting", enabled, E.Approved],
    ["Declined when not awaiting", downloading, E.Declined],
    ["Install while installed", enabled, E.Install],
    ["Install while downloading", downloading, E.Install],
    ["Enable while enabled", enabled, E.Enable],
    ["Disable while available", available, E.Disable],
    ["Update without an update", enabled, E.Update],
    ["Remove while available", available, E.Remove],
    ["Remove while removing", removing, E.Remove],
    ["Removed when not removing", enabled, E.Removed],
    ["Fail when idle", enabled, E.Fail],
    ["Retry when not failed", enabled, E.Retry],
    ["UpdateFound while downloading", downloading, E.UpdateFound],
  ];
  test.each(table)("%s", (_name, from, event) => {
    expect(reduceCommunity(from, ev(event))).toBe(from);
  });
});

describe("community state: failure and retry", () => {
  test.each([downloading, awaiting, removing])("Fail from %p keeps the state it left, and Retry returns to it", (from) => {
    const failed = reduceCommunity(from, { event: E.Fail, reason: "boom" });
    expect(failed).toEqual({ state: S.Failed, reason: "boom", previous: from });
    expect(reduceCommunity(failed, ev(E.Retry))).toBe(from);
  });

  test("a failed plugin ignores every event but Retry", () => {
    const failed = reduceCommunity(downloading, { event: E.Fail, reason: "boom" });
    for (const event of Object.values(E).filter((one) => one !== E.Retry)) {
      expect(reduceCommunity(failed, ev(event))).toBe(failed);
    }
  });
});

describe("community actions are derived from the state", () => {
  const A = CommunityAction;
  const table: readonly [CommunityStateValue, readonly CommunityAction[]][] = [
    [available, [A.Install]],
    [downloading, []],
    [awaiting, [A.Approve, A.Decline]],
    [disabled, [A.Enable, A.Remove]],
    [enabled, [A.Disable, A.Remove]],
    [updateOn, [A.Update, A.Disable, A.Remove]],
    [updateOff, [A.Update, A.Enable, A.Remove]],
    [removing, []],
    [{ state: S.Failed, reason: "x", previous: downloading }, [A.Retry]],
  ];
  test.each(table)("%p", (from, actions) => {
    expect(communityActions(from)).toEqual(actions);
  });
});
