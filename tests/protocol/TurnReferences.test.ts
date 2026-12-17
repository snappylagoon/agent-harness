import { describe, expect, test } from "bun:test";

import { CONTEXT_REFERENCE_KINDS } from "@agent-harness/core/ContextReferenceKind";
import { turns } from "@agent-harness/protocol/methods/Turns";
import { ContextReferenceKind } from "@agent-harness/protocol/wire/Views";

// `references` on turns.start and turns.steer: the typed pills next to the text.

const base = { session_id: "s1", message: "hi $pdf" };
const methods = [turns["turns.start"], turns["turns.steer"]] as const;

describe("turn references", () => {
  test("the protocol enum lists the kinds of core", () => {
    expect(ContextReferenceKind.options).toEqual([...CONTEXT_REFERENCE_KINDS]);
  });

  for (const method of methods) {
    const accepted: [string, unknown][] = [
      ...CONTEXT_REFERENCE_KINDS.map((kind): [string, unknown] => [`${kind} with a label`, { kind, id: "x", label: "X" }]),
      ...CONTEXT_REFERENCE_KINDS.map((kind): [string, unknown] => [`${kind} without a label`, { kind, id: "x" }]),
    ];
    test.each(accepted)(`${method.method} accepts a %s`, (_name, reference) => {
      expect(method.params.safeParse({ ...base, references: [reference] }).success).toBe(true);
    });

    const refused: [string, unknown][] = [
      ["an unknown kind", { kind: "link", id: "x" }],
      ["an extra key", { kind: "skill", id: "x", start: 3 }],
      ["an empty id", { kind: "file", id: "" }],
    ];
    test.each(refused)(`${method.method} refuses %s`, (_name, reference) => {
      expect(method.params.safeParse({ ...base, references: [reference] }).success).toBe(false);
    });
  }
});
