import { describe, expect, test } from "bun:test";

import { ToolEventKind as E, ToolState as S, TRANSITIONS, isOffered, isRunnable, newTool, reduceTool } from "@agent-harness/plugin-script-tools/Lifecycle";
import type { ToolEvent, ToolLifecycle } from "@agent-harness/plugin-script-tools/Lifecycle";

const draft = newTool(2, "h2");
const validated: ToolLifecycle = { kind: S.validated, version: 2, hash: "h2" };
const active: ToolLifecycle = { kind: S.active, version: 2, hash: "h2", pending: null, updateError: null };
const updating: ToolLifecycle = { ...active, pending: { version: 3, hash: "h3" } } as ToolLifecycle;
const disabled: ToolLifecycle = { kind: S.disabled, version: 2, hash: "h2" };
const failed: ToolLifecycle = { kind: S.failed, version: 2, hash: "h2", reason: "x" };

const mismatch: ToolEvent = { kind: E.hashMismatch, version: 2, hash: "bad", reason: "hash differs" };

describe("tool lifecycle: legal transitions", () => {
  const cases: [string, ToolLifecycle, ToolEvent, Partial<ToolLifecycle>][] = [
    ["draft validated", draft, { kind: E.validated, version: 2, hash: "h2" }, { kind: S.validated }],
    ["validated activated", validated, { kind: E.activated, version: 2 }, { kind: S.active }],
    ["validated disabled", validated, { kind: E.disabled, version: 2 }, { kind: S.disabled }],
    ["active disabled", active, { kind: E.disabled, version: 2 }, { kind: S.disabled }],
    ["disabled enabled", disabled, { kind: E.enabled, version: 2 }, { kind: S.active }],
    ["failed validated again", failed, { kind: E.validated, version: 3, hash: "h3" }, { kind: S.validated, version: 3, hash: "h3" }],
    ["update started keeps the version", active, { kind: E.updateStarted, version: 3, hash: "h3" }, { kind: S.active, version: 2, pending: { version: 3, hash: "h3" } }],
    ["update validated swaps", updating, { kind: E.updateValidated, version: 3, hash: "h3" }, { kind: S.active, version: 3, hash: "h3", pending: null }],
    ["update failed keeps the previous", updating, { kind: E.updateFailed, version: 3, reason: "bad" }, { kind: S.active, version: 2, pending: null, updateError: "bad" }],
  ];
  test.each(cases)("%s", (_name, state, event, expected) => {
    expect(reduceTool(state, event)).toMatchObject(expected);
  });
});

describe("tool lifecycle: hash mismatch moves every state to failed", () => {
  test.each([draft, validated, active, updating, disabled, failed])("from $kind", (state) => {
    expect(reduceTool(state, mismatch)).toMatchObject({ kind: S.failed, reason: "hash differs", hash: "bad" });
  });
});

describe("tool lifecycle: delete", () => {
  test.each([draft, validated, active, disabled, failed])("from $kind the tool is gone", (state) => {
    expect(reduceTool(state, { kind: E.deleted, version: 2 })).toBeNull();
  });
  test("an event on a gone tool is ignored", () => {
    expect(reduceTool(null, { kind: E.activated, version: 2 })).toBeNull();
  });
});

describe("tool lifecycle: illegal and stale events leave the same state", () => {
  const states: ToolLifecycle[] = [draft, validated, active, disabled, failed];
  const sample = (kind: string): ToolEvent =>
    ({ kind, version: 2, hash: "h2", reason: "r" }) as ToolEvent;
  const illegal = states.flatMap((state) =>
    Object.values(E)
      .filter((kind) => !TRANSITIONS[state.kind].includes(kind))
      .map((kind): [string, ToolLifecycle, ToolEvent] => [`${state.kind} ignores ${kind}`, state, sample(kind)]),
  );
  test.each(illegal)("%s", (_name, state, event) => {
    expect(reduceTool(state, event)).toBe(state);
  });

  const stale: [string, ToolLifecycle, ToolEvent][] = [
    ["old activated", { ...validated, version: 3 } as ToolLifecycle, { kind: E.activated, version: 2 }],
    ["old disabled", { ...active, version: 3 } as ToolLifecycle, { kind: E.disabled, version: 2 }],
    ["old hash mismatch", { ...active, version: 3 } as ToolLifecycle, { ...mismatch, version: 2 }],
    ["old update failed under a newer pending", { ...updating, pending: { version: 4, hash: "h4" } } as ToolLifecycle, { kind: E.updateFailed, version: 3, reason: "r" }],
    ["old update validated under a newer pending", { ...updating, pending: { version: 4, hash: "h4" } } as ToolLifecycle, { kind: E.updateValidated, version: 3, hash: "h3" }],
    ["update started for the running version", active, { kind: E.updateStarted, version: 2, hash: "h2" }],
    ["update validated without a pending", active, { kind: E.updateValidated, version: 3, hash: "h3" }],
  ];
  test.each(stale)("%s", (_name, state, event) => {
    expect(reduceTool(state, event)).toBe(state);
  });
});

describe("tool lifecycle: derived flags", () => {
  test.each([
    [draft, false],
    [validated, false],
    [active, true],
    [updating, true],
    [disabled, false],
    [failed, false],
    [null, false],
  ] as const)("runnable and offered of %j", (state, expected) => {
    expect(isRunnable(state)).toBe(expected);
    expect(isOffered(state)).toBe(expected);
  });
});
