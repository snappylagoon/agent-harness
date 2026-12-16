import { describe, expect, test } from "bun:test";

import {
  initialShortcut, PUSH_TO_TALK_HOLD_MS, reduceShortcut, ShortcutEffect as E, ShortcutEventKind as K, ShortcutMode as M, type ShortcutEvent, type ShortcutState,
} from "@agent-harness/app/features/dictation/Shortcut";

const down = (at: number, repeat = false): ShortcutEvent => ({ kind: K.Down, at, repeat });
const up = (at: number): ShortcutEvent => ({ kind: K.Up, at });
const pressed: ShortcutState = { mode: M.Pressed, at: 1000 };
const toggled: ShortcutState = { mode: M.Toggled };
const releasing: ShortcutState = { mode: M.Releasing };

describe("transition table", () => {
  test.each<[string, ShortcutState, ShortcutEvent, ShortcutState, string]>([
    ["Idle+Down starts", initialShortcut, down(1000), pressed, E.Start],
    ["Pressed+Up after the hold is push to talk", pressed, up(1000 + PUSH_TO_TALK_HOLD_MS), initialShortcut, E.Stop],
    ["Pressed+Up just before the hold is a tap", pressed, up(1000 + PUSH_TO_TALK_HOLD_MS - 1), toggled, E.None],
    ["Toggled+Down toggles off", toggled, down(5000), releasing, E.Stop],
    ["Releasing+Up is swallowed", releasing, up(5100), initialShortcut, E.None],
    ["Pressed+Escape cancels", pressed, { kind: K.Escape }, initialShortcut, E.Cancel],
    ["Toggled+Escape cancels", toggled, { kind: K.Escape }, initialShortcut, E.Cancel],
    ["Idle+Escape is nothing", initialShortcut, { kind: K.Escape }, initialShortcut, E.None],
    ["Releasing+Escape is nothing", releasing, { kind: K.Escape }, releasing, E.None],
    ["Idle+Up is nothing", initialShortcut, up(10), initialShortcut, E.None],
    ["Toggled+Up is nothing", toggled, up(10), toggled, E.None],
    ["Pressed+Down (second key) is nothing", pressed, down(1100), pressed, E.None],
    ["SessionEnded resets Pressed", pressed, { kind: K.SessionEnded }, initialShortcut, E.None],
    ["SessionEnded resets Toggled", toggled, { kind: K.SessionEnded }, initialShortcut, E.None],
  ])("%s", (_name, from, event, next, effect) => {
    expect(reduceShortcut(from, event)).toEqual({ state: next, effect });
  });

  test.each<[string, ShortcutState]>([["Idle", initialShortcut], ["Pressed", pressed], ["Toggled", toggled], ["Releasing", releasing]])("auto-repeat is ignored in %s", (_name, from) => {
    expect(reduceShortcut(from, down(2000, true))).toEqual({ state: from, effect: E.None });
  });
});

