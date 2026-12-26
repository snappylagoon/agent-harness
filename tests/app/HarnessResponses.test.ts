import { expect, test } from "bun:test";

import { newestHarnessResponse, harnessModelsAtStatus } from "@agent-harness/app/features/models/HarnessResponses";

test.each([
  ["newer", 3, "incoming"],
  ["duplicate", 2, "incoming"],
  ["stale", 1, "current"],
] as const)("%s harness response preserves probe ordering per identity", (_label, probeId, expected) => {
  const current = { harnessId: "codex", probeId: 2, name: "current" };
  const incoming = { harnessId: "codex", probeId, name: "incoming" };
  const other = { harnessId: "grok", probeId: 1, name: "other" };
  expect(newestHarnessResponse({ harnesses: [current] }, { harnesses: [incoming, other] }).harnesses).toEqual([
    expected === "current" ? current : incoming, other,
  ]);
});

test.each<[string, number, string, string[]]>([
  ["newer sign-out", 3, "signed_out", []],
  ["newer ready account awaiting discovery", 3, "ready", []],
  ["same probe", 2, "ready", ["model"]],
  ["older status", 1, "signed_out", ["model"]],
] as const)("%s cannot restore stale account models", (_name, probeId, state, expected) => {
  const models = { harnesses: [{ harnessId: "codex", probeId: 2, state: "ready", models: ["model"] }] };
  const result = harnessModelsAtStatus(models, { harnesses: [{ harnessId: "codex", probeId, state }] });
  expect(result.harnesses[0]?.models).toEqual(expected);
});
