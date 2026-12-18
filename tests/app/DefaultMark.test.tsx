import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import { DEFAULT_LABEL, DefaultMark } from "@agent-harness/app/components/ui/default-mark";
import { shownValue, withDefaultText } from "@agent-harness/app/lib/Defaults";
import { LIMIT_FIELDS, isDefaultLimit, reasoningChoicesOf } from "@agent-harness/app/features/settings/TypeSettings";
import type { LimitState } from "@agent-harness/app/features/settings/TypeSettings";
import { unsetBoolLabel } from "@agent-harness/app/features/models/RowEditor";
import { defaultMicrophoneName } from "@agent-harness/app/features/settings/VoiceModel";

// The soft default indicator: a control names the value in effect and marks it as the default, it never says "Default" in place of the value.

describe("the default mark", () => {
  test("the badge is a muted D that says Default", () => {
    const html = renderToStaticMarkup(<DefaultMark />);
    expect(html).toContain('data-variant="badge"');
    expect(html).toContain('aria-label="Default"');
    expect(html).toContain("text-muted-foreground");
    expect(html).toMatch(/>D</);
  });

  test("the text variant is the muted (default) after a name", () => {
    const html = renderToStaticMarkup(<DefaultMark variant="text" className="ml-1" />);
    expect(html).toContain('data-variant="text"');
    expect(html).toContain("(default)");
    expect(html).toContain("ml-1");
    expect(DEFAULT_LABEL).toBe("Default");
  });
});

describe("the value a control shows", () => {
  // [stored, default, shown]
  const cases: [string, string | null | undefined, string, { value: string; isDefault: boolean }][] = [
    ["unset", undefined, "opus", { value: "opus", isDefault: true }],
    ["null", null, "opus", { value: "opus", isDefault: true }],
    ["blank", "", "opus", { value: "opus", isDefault: true }],
    ["explicit, equal to the default", "opus", "opus", { value: "opus", isDefault: true }],
    ["explicit, another value", "haiku", "opus", { value: "haiku", isDefault: false }],
  ];
  test.each(cases)("%s", (_name, stored, fallback, shown) => {
    expect(shownValue(stored, fallback)).toEqual(shown);
  });

  test("plain-text places write the mark as text", () => {
    expect(withDefaultText("Opus")).toBe("Opus (default)");
  });
});

describe("the choices that name the default", () => {
  const field = LIMIT_FIELDS[0]!;
  // [state, is it the default]
  const limits: [LimitState, boolean][] = [
    [{ kind: "default" }, true],
    [{ kind: "none" }, true],
    [{ kind: "value", value: 25 }, false],
  ];
  test.each(limits)("a limit set to %o", (state, expected) => {
    expect(isDefaultLimit(field, state)).toBe(expected);
  });

  test("a limit set to a number the default already is", () => {
    expect(isDefaultLimit({ ...field, fallback: 4 }, { kind: "value", value: 4 })).toBe(true);
    expect(isDefaultLimit({ ...field, fallback: 4 }, { kind: "none" })).toBe(false);
  });

  // [levels, default level, current, choices as value:label]
  const levels: [string[], string | null, string, string[]][] = [
    [["low", "medium", "high"], "medium", "", ["default:Medium", "low:Low", "high:High"]],
    [["low", "medium", "high"], "medium", "high", ["default:Medium", "low:Low", "high:High"]],
    [["low", "high"], null, "", ["default:The model's own level", "low:Low", "high:High"]],
    [["low"], "low", "max", ["default:Low", "max:xHigh"]],
  ];
  test.each(levels)("reasoning of %o, default %o, current %o", (all, own, current, expected) => {
    const choices = reasoningChoicesOf(current, all, own);
    expect(choices.map((choice) => `${choice.value}:${choice.label}`)).toEqual(expected);
    expect(choices.filter((choice) => choice.isDefault === true).map((choice) => choice.value)).toEqual(own === null ? [] : ["default"]);
  });

  test("a yes/no field names what it inherits", () => {
    expect([unsetBoolLabel("true"), unsetBoolLabel("false"), unsetBoolLabel("")]).toEqual(["On (default)", "Off (default)", "Not set"]);
  });

  test("the system microphone is named by the browser's default entry", () => {
    const entry = (deviceId: string, label: string) => ({ kind: "audioinput", deviceId, label });
    expect(defaultMicrophoneName([entry("default", "Default - Headset (USB)"), entry("mic-1", "Headset (USB)")])).toBe("Headset (USB)");
    expect(defaultMicrophoneName([entry("default", ""), entry("mic-1", "")])).toBeNull();
  });
});
