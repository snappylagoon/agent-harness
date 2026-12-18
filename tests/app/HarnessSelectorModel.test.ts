import { describe, expect, test } from "bun:test";

import {
  HarnessPickEventType as E,
  HarnessPickKind,
  IDLE_HARNESS_PICK,
  carryModel,
  composerHarnessChoices,
  effectiveHarness,
  harnessLabel,
  layerWithHarness,
  reduceHarnessPick,
  shownHarness,
} from "@agent-harness/app/features/chat/HarnessSelectorModel";
import type { HarnessPick } from "@agent-harness/app/features/chat/HarnessSelectorModel";
import { harnessEntries } from "@agent-harness/app/features/chat/Models";
import type { HarnessWire } from "@agent-harness/app/features/settings/HarnessesModel";

// The pure part of the composer's Harness selector: the save state, the choices, the model carried over a switch.

const saving = (shown: string, inFlight: string, queued: string | null): HarnessPick => ({ kind: HarnessPickKind.Saving, shown, inFlight, queued });
const failed = (attempted: string): HarnessPick => ({ kind: HarnessPickKind.Failed, attempted });
const confirmed = (value: string): HarnessPick => ({ kind: HarnessPickKind.Confirmed, value });

describe("the harness pick state", () => {
  test.each([
    ["idle, picked: save it", IDLE_HARNESS_PICK, { type: E.Picked, value: "codex" }, saving("codex", "codex", null), "codex"],
    ["failed, picked: save it", failed("codex"), { type: E.Picked, value: "grok" }, saving("grok", "grok", null), "grok"],
    ["saving, picked: the newest waits", saving("codex", "codex", null), { type: E.Picked, value: "" }, saving("", "codex", ""), null],
    ["saving, picked twice: only the last waits", saving("", "codex", ""), { type: E.Picked, value: "grok" }, saving("grok", "codex", "grok"), null],
    ["saving, saved: hold until query observes it", saving("codex", "codex", null), { type: E.Saved, value: "codex" }, confirmed("codex"), null],
    ["confirmed, old query data: keep the choice", confirmed("codex"), { type: E.Observed, value: "" }, confirmed("codex"), null],
    ["confirmed, matching query data: idle", confirmed("codex"), { type: E.Observed, value: "codex" }, IDLE_HARNESS_PICK, null],
    ["confirmed, another pick: save it", confirmed("codex"), { type: E.Picked, value: "grok" }, saving("grok", "grok", null), "grok"],
    ["saving, query changes: keep optimistic choice", saving("codex", "codex", null), { type: E.Observed, value: "" }, saving("codex", "codex", null), null],
    ["saving, saved with one waiting: send it", saving("", "codex", ""), { type: E.Saved, value: "codex" }, saving("", "", null), ""],
    ["saving, failed: failed", saving("codex", "codex", null), { type: E.SaveFailed, value: "codex" }, failed("codex"), null],
    ["saving, failed with one waiting: send it", saving("grok", "codex", "grok"), { type: E.SaveFailed, value: "codex" }, saving("grok", "grok", null), "grok"],
    ["saving, a stale result is dropped", saving("grok", "grok", null), { type: E.Saved, value: "codex" }, saving("grok", "grok", null), null],
    ["idle, a late result is dropped", IDLE_HARNESS_PICK, { type: E.Saved, value: "codex" }, IDLE_HARNESS_PICK, null],
    ["failed, a late result is dropped", failed("codex"), { type: E.SaveFailed, value: "codex" }, failed("codex"), null],
  ] as const)("%s", (_name, state, event, next, send) => {
    expect(reduceHarnessPick(state, event)).toEqual({ state: next, send });
  });

  test.each([
    [IDLE_HARNESS_PICK, "codex", "codex"],
    [failed("grok"), "codex", "codex"],
    [saving("grok", "codex", "grok"), "codex", "grok"],
    [confirmed("codex"), "", "codex"],
  ] as const)("the button shows %j over the session's %s as %s", (state, fromSession, shown) => {
    expect(shownHarness(state, fromSession)).toBe(shown);
  });
});

const wire = (harnessId: string, name: string, state: string, version: string | null = "1.0.0") => ({ harnessId, name, state, version, minimumVersion: "1.0.0", installHint: "", loginCommand: "x login", docsUrl: "", recordedVersion: "1.0.0", canStart: state === "ready", canSignIn: state === "signed_out", canInstall: false, probeId: 1, probedAt: null }) as unknown as HarnessWire;

describe("the composer's choices", () => {
  const wires = [wire("claude_code", "Claude Code", "ready"), wire("codex", "Codex", "signed_out")];

  test("the default first, a ready harness enabled, a signed-out one disabled with the sign-in hint", () => {
    const rows = composerHarnessChoices(wires, null);
    expect(rows.map((row) => [row.value, row.disabled, row.hint])).toEqual([["", false, null], ["claude_code", false, null], ["codex", true, "Sign in under Settings > Harnesses"]]);
  });

  test("the stored harness stays selectable even when not ready", () => {
    expect(composerHarnessChoices(wires, "codex").find((row) => row.value === "codex")?.disabled).toBe(false);
  });

  test.each([
    ["", "agha", true],
    ["codex", "Codex", false],
    ["grok", "grok", false],
  ])("the harness %j shows as the name %s (default marker: %s), never as \"Default\"", (value, name, isDefault) => {
    expect(harnessLabel(value, wires)).toEqual({ name, isDefault });
  });

  test("the first choice is the built-in harness, named agha, marked as the default", () => {
    const first = composerHarnessChoices(wires, null)[0];
    expect([first?.value, first?.label, first?.isDefault]).toEqual(["", "agha (default)", true]);
  });

  test.each([
    [{ harness: "codex" }, "codex"],
    [{}, ""],
    [null, ""],
    [{ harness: 3 }, ""],
  ])("the effective harness of %j is %j", (effective, expected) => {
    expect(effectiveHarness(effective)).toBe(expected);
  });
});

describe("the layer and the model of a switch", () => {
  test.each([
    [{ agent: { x: 1 } }, "codex", { agent: { x: 1 }, harness: "codex" }],
    [{ harness: "codex", a: 1 }, "grok", { a: 1, harness: "grok" }],
    [{ harness: "codex", a: 1 }, "", { a: 1 }],
  ])("the layer %j with %j is %j", (config, value, expected) => {
    expect(layerWithHarness(config, value)).toEqual(expected);
  });

  test.each([
    ["sonnet", ["sonnet", "opus"], "sonnet"],
    ["gpt-5", ["sonnet", "opus"], ""],
    ["", ["sonnet"], ""],
    ["bedrock-eu:x", [], ""],
  ])("the model %j against %j is carried as %j", (current, listed, expected) => {
    expect(carryModel(current, listed)).toBe(expected);
  });
});

describe("harnessEntries", () => {
  test("native levels and labels retain Max, Ultra and Persistent", () => {
    const efforts = ["low", "medium", "high", "xhigh", "max", "ultra", "persistent"];
    const [entry] = harnessEntries([{ harnessId: "codex", name: "Codex", models: [{ id: "native", name: "Native", isDefault: true, reasoning: { supportedEfforts: efforts, defaultEffort: "max" } }] }]);
    expect(entry?.efforts).toEqual(efforts);
    expect(entry?.defaultEffort).toBe("max");
  });
  test.each([
    { reasoning: undefined, kind: "unknown", defaultEffort: null },
    { reasoning: { supportedEfforts: [], defaultEffort: undefined }, kind: "none", defaultEffort: null },
    { reasoning: { supportedEfforts: ["low", "medium", "high", "xhigh"], defaultEffort: "high" }, kind: "levels", defaultEffort: "high" },
  ])("harness reasoning metadata produces $kind", ({ reasoning, kind, defaultEffort }) => {
    const [entry] = harnessEntries([{ harnessId: "codex", name: "Codex", models: [{ id: "native", name: "Native", isDefault: true, ...(reasoning === undefined ? {} : { reasoning }) }] }]);
    expect(entry?.reasoning).toBe(kind);
    expect(entry?.defaultEffort).toBe(defaultEffort);
    if (kind === "levels") expect(entry?.efforts).toEqual(["low", "medium", "high", "xhigh"]);
  });
  const rows = [
    { harnessId: "claude_code", name: "Claude Code", models: [{ id: "sonnet", name: "Sonnet", isDefault: true }, { id: "opus", name: "Opus", isDefault: false }] },
    { harnessId: "codex", name: "Codex", models: [{ id: "gpt-5", name: "GPT-5", isDefault: true }] },
  ];

  test("one group per harness, named after it, the model id as the address, reasoning unknown", () => {
    const entries = harnessEntries(rows);
    expect(entries.map((entry) => [entry.address, entry.groupId, entry.groupName, entry.reasoning, entry.efforts.length])).toEqual([
      ["sonnet", "harness:claude_code", "Claude Code", "unknown", 0],
      ["opus", "harness:claude_code", "Claude Code", "unknown", 0],
      ["gpt-5", "harness:codex", "Codex", "unknown", 0],
    ]);
  });
});
