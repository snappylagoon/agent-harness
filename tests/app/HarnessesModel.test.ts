import { describe, expect, test } from "bun:test";

import { HarnessAvailability } from "@agent-harness/core/Harnesses";
import { HarnessActionKind, HarnessTone, UNKNOWN_HARNESS_STATE, actionText, harnessRow, versionText } from "@agent-harness/app/features/settings/HarnessesModel";
import type { HarnessWire } from "@agent-harness/app/features/settings/HarnessesModel";

// The wire row of `harnesses.status` as a view row: the badge and the one action follow the state and the host's can_* answers.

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
