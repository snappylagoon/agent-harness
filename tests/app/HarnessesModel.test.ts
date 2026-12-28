import { describe, expect, test } from "bun:test";

import { HarnessAvailability } from "@agent-harness/core/Harnesses";
import { HarnessActionKind, HarnessTone, SIGNS_IN_ON_FIRST_RUN, SIGN_IN_IDLE, SignInEventKind, SignInPhase, UNKNOWN_HARNESS_STATE, actionText, harnessRow, installButton, signInButton, signInReducer, versionText } from "@agent-harness/app/features/settings/HarnessesModel";
import type { HarnessWire, SignInEvent, SignInState } from "@agent-harness/app/features/settings/HarnessesModel";


const wire = (over: Partial<HarnessWire>): HarnessWire => ({
  harnessId: "codex", name: "Codex", state: "ready", version: "0.100.0", minimumVersion: "0.100.0", recordedVersion: "0.100.0", installHint: "npm i -g @openai/codex", loginCommand: "codex login", docsUrl: "https://example.test",
  canStart: false, canSignIn: false, canInstall: false, probeId: 1, probedAt: null, ...over,
} as HarnessWire);

describe("harnessRow", () => {
  test.each([
    { state: HarnessAvailability.Missing, flags: { canInstall: true }, label: "Not installed", tone: HarnessTone.Warning, action: HarnessActionKind.Install, text: "npm i -g @openai/codex" },
    { state: HarnessAvailability.Outdated, flags: { canInstall: true }, label: "Update needed", tone: HarnessTone.Warning, action: HarnessActionKind.Install, text: "npm i -g @openai/codex" },
    { state: HarnessAvailability.SignedOut, flags: { canSignIn: true }, label: "Signed out", tone: HarnessTone.Warning, action: HarnessActionKind.SignIn, text: "codex login" },
    { state: HarnessAvailability.Ready, flags: { canStart: true }, label: "Ready", tone: HarnessTone.Good, action: HarnessActionKind.None, text: null },
    { state: HarnessAvailability.UnsupportedVersion, flags: {}, label: "Version not supported", tone: HarnessTone.Danger, action: HarnessActionKind.None, text: null },
  ])("$state: label, tone and action", ({ state, flags, label, tone, action, text }) => {
    const row = harnessRow(wire({ state, ...flags }));
    expect(row).toMatchObject({ state, label, tone });
    expect(row.action.kind).toBe(action);
    expect(actionText(row.action)).toBe(text);
  });

  test("a state this app does not know is shown as unknown, with no action", () => {
    const row = harnessRow(wire({ state: "paused" as never, canInstall: true }));
    expect(row).toMatchObject({ state: UNKNOWN_HARNESS_STATE, wireState: "paused", label: "Unknown state", tone: HarnessTone.Neutral });
    expect(row.action.kind).toBe(HarnessActionKind.None);
  });

  test("the action follows the flags, not the state: install wins over sign in", () => {
    expect(harnessRow(wire({ state: "ready", canInstall: true, canSignIn: true })).action.kind).toBe(HarnessActionKind.Install);
  });

  test.each([
    { version: "1.2.3", text: "1.2.3" },
    { version: null, text: "needs 0.100.0 or newer" },
  ])("the version text of $version", ({ version, text }) => {
    expect(versionText(harnessRow(wire({ version })))).toBe(text);
  });
});

describe("sign-in action", () => {
  test("a login command makes a runnable Sign in action; an empty one shows the first-run text", () => {
    const run = harnessRow(wire({ state: "signed_out", canSignIn: true }));
    expect(run.action).toEqual({ kind: HarnessActionKind.SignIn, command: "codex login", canRun: true });
    const none = harnessRow(wire({ state: "signed_out", canSignIn: true, loginCommand: "" }));
    expect(none.action).toMatchObject({ kind: HarnessActionKind.SignIn, canRun: false });
    expect(actionText(none.action)).toBe(SIGNS_IN_ON_FIRST_RUN);
  });

  test("an install action carries the docs url and canRun when installCommand is present", () => {
    expect(harnessRow(wire({ state: "missing", canInstall: true, installCommand: "npm install -g @openai/codex" })).action).toEqual({
      kind: HarnessActionKind.Install,
      hint: "npm i -g @openai/codex",
      command: "npm install -g @openai/codex",
      canRun: true,
      docsUrl: "https://example.test",
    });
    expect(harnessRow(wire({ state: "missing", canInstall: true, installCommand: "" })).action).toMatchObject({
      kind: HarnessActionKind.Install,
      canRun: false,
      docsUrl: "https://example.test",
    });
    expect(installButton(SIGN_IN_IDLE)).toEqual({ label: "Install", disabled: false });
    expect(installButton({ phase: SignInPhase.Waiting, terminalId: "t1" })).toEqual({ label: "Installing...", disabled: true });
  });
});

describe("signInReducer", () => {
  const opening: SignInState = { phase: SignInPhase.Opening };
  const waiting: SignInState = { phase: SignInPhase.Waiting, terminalId: "t1" };
  const failed: SignInState = { phase: SignInPhase.Failed, message: "no terminal" };
  const click: SignInEvent = { kind: SignInEventKind.Click };
  const opened: SignInEvent = { kind: SignInEventKind.Opened, terminalId: "t1" };
  const fail: SignInEvent = { kind: SignInEventKind.Failed, message: "no terminal" };
  const changed: SignInEvent = { kind: SignInEventKind.AvailabilityChanged };
  const dismissed: SignInEvent = { kind: SignInEventKind.Dismissed };
  const exited: SignInEvent = { kind: SignInEventKind.Exited };
  const finished: SignInState = { phase: SignInPhase.Finished, terminalId: "t1" };

  test.each([
    { from: SIGN_IN_IDLE, event: click, to: opening },
    { from: failed, event: click, to: opening },
    { from: opening, event: opened, to: waiting },
    { from: opening, event: fail, to: failed },
    { from: opening, event: changed, to: SIGN_IN_IDLE },
    { from: waiting, event: changed, to: SIGN_IN_IDLE },
    { from: waiting, event: dismissed, to: SIGN_IN_IDLE },
    { from: waiting, event: exited, to: finished },
    { from: opening, event: exited, to: opening },
    { from: finished, event: click, to: opening },
    { from: finished, event: changed, to: SIGN_IN_IDLE },
    { from: failed, event: dismissed, to: SIGN_IN_IDLE },
    { from: opening, event: click, to: opening },
    { from: waiting, event: click, to: waiting },
    { from: SIGN_IN_IDLE, event: opened, to: SIGN_IN_IDLE },
    { from: waiting, event: opened, to: waiting },
    { from: waiting, event: fail, to: waiting },
    { from: SIGN_IN_IDLE, event: changed, to: SIGN_IN_IDLE },
    { from: failed, event: changed, to: failed },
    { from: SIGN_IN_IDLE, event: dismissed, to: SIGN_IN_IDLE },
  ])("$from.phase + $event.kind gives $to.phase", ({ from, event, to }) => {
    expect(signInReducer(from, event)).toEqual(to);
  });

  test.each([
    { state: SIGN_IN_IDLE, label: "Sign in", disabled: false },
    { state: opening, label: "Opening...", disabled: true },
    { state: waiting, label: "Waiting for sign in...", disabled: true },
    { state: failed, label: "Try again", disabled: false },
  ])("the button of $state.phase", ({ state, label, disabled }) => {
    expect(signInButton(state)).toEqual({ label, disabled });
  });
});
