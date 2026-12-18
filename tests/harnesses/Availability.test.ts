import { describe, expect, test } from "bun:test";
import { HarnessAvailability } from "@agent-harness/core";
import {
  AvailabilityEventKind,
  INITIAL_AVAILABILITY,
  availabilityFlags,
  compareVersions,
  parseVersion,
  reduceAvailability,
  type AvailabilityEvent,
  type HarnessAvailabilityState,
  type ProbeFinding,
} from "@agent-harness/harnesses";

const A = HarnessAvailability;
const missing: ProbeFinding = { kind: A.Missing, installHint: "install it" };
const ready: ProbeFinding = { kind: A.Ready, version: "2.1.3" };
const signedOut: ProbeFinding = { kind: A.SignedOut, version: "2.1.3" };
const outdated: ProbeFinding = { kind: A.Outdated, found: "1.0.0", minimum: "2.1.0" };
const event = (kind: AvailabilityEvent["kind"], probeId: number, finding: ProbeFinding): AvailabilityEvent => ({ kind, probeId, finding });
const at = (finding: ProbeFinding, probeId: number): HarnessAvailabilityState => ({ ...finding, probeId });

describe("reduceAvailability transitions", () => {
  const E = AvailabilityEventKind;
  const table: [string, HarnessAvailabilityState, AvailabilityEvent, HarnessAvailability][] = [
    ["start, binary missing", INITIAL_AVAILABILITY, event(E.ProbeResult, 1, missing), A.Missing],
    ["start, too old", INITIAL_AVAILABILITY, event(E.ProbeResult, 1, outdated), A.Outdated],
    ["start, signed out", INITIAL_AVAILABILITY, event(E.ProbeResult, 1, signedOut), A.SignedOut],
    ["start, all good", INITIAL_AVAILABILITY, event(E.ProbeResult, 1, ready), A.Ready],
    ["signed_out, login then ok", at(signedOut, 1), event(E.LoginFinished, 2, ready), A.Ready],
    ["signed_out, login then still signed out", at(signedOut, 1), event(E.LoginFinished, 2, signedOut), A.SignedOut],
    ["ready, login event ignored", at(ready, 1), event(E.LoginFinished, 2, signedOut), A.Ready],
    ["missing, install then ok", at(missing, 1), event(E.InstallFinished, 2, ready), A.Ready],
    ["missing, install then signed out", at(missing, 1), event(E.InstallFinished, 2, signedOut), A.SignedOut],
    ["ready, install event ignored", at(ready, 1), event(E.InstallFinished, 2, missing), A.Ready],
    ["ready, a later probe says missing", at(ready, 1), event(E.ProbeResult, 2, missing), A.Missing],
  ];
  test.each(table)("%s", (_name, from, ev, to) => {
    expect(reduceAvailability(from, ev).kind).toBe(to);
  });

  test("a stale probe is ignored and the same object comes back", () => {
    const state = at(ready, 5);
    expect(reduceAvailability(state, event(E.ProbeResult, 4, missing))).toBe(state);
  });

  test("the applied state carries the probe id", () => {
    expect(reduceAvailability(INITIAL_AVAILABILITY, event(E.ProbeResult, 3, ready)).probeId).toBe(3);
  });
});

describe("versions", () => {
  test.each([
    ["claude 2.1.3 (Claude Code)", [2, 1, 3]],
    ["codex-cli 0.161.0", [0, 161, 0]],
    ["v1.4", [1, 4, 0]],
    ["no version here", null],
  ] as const)("parse %s", (text, expected) => {
    expect(parseVersion(text)).toEqual(expected as never);
  });

  test.each([
    ["2.1.3", "2.1.3", 0],
    ["2.1.2", "2.1.3", -1],
    ["2.2.0", "2.1.9", 1],
    ["10.0.0", "9.9.9", 1],
  ] as const)("compare %s with %s", (a, b, sign) => {
    expect(Math.sign(compareVersions(a, b) ?? NaN)).toBe(sign);
  });

  test("compare with no version is null", () => {
    expect(compareVersions("x", "1.0.0")).toBeNull();
  });
});

describe("availabilityFlags", () => {
  test.each([
    [at(missing, 1), { canStart: false, canSignIn: false, canInstall: true }],
    [at(outdated, 1), { canStart: false, canSignIn: false, canInstall: true }],
    [at(signedOut, 1), { canStart: false, canSignIn: true, canInstall: false }],
    [at(ready, 1), { canStart: true, canSignIn: false, canInstall: false }],
    [at({ kind: A.UnsupportedVersion, found: "9.0.0", recorded: "2.1.0" }, 1), { canStart: false, canSignIn: false, canInstall: false }],
    [INITIAL_AVAILABILITY, { canStart: false, canSignIn: false, canInstall: false }],
  ])("flags for %#", (state, flags) => {
    expect(availabilityFlags(state)).toEqual(flags);
  });
});
