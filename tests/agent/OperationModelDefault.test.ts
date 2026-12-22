import { describe, expect, test } from "bun:test";

import { operationSettings, operationsWithModelDefaults } from "@agent-harness/agent";
import type { OperationsSettings } from "@agent-harness/agent";

const ID = "catalogue.select";
const models = { [ID]: "gw:small" };
const modelsOf = (settings: OperationsSettings | undefined): string[] => operationSettings(operationsWithModelDefaults(settings, models), ID).executors.map((e) => e.model);

describe("the profile default model of an operation", () => {
  test.each([
    ["session sets an executor for the operation: it wins", { catalogue: { operations: { select: { executors: [{ endpoint: "chat", model: "own:model" }] } } } }, ["own:model"]],
    ["session sets nothing: the profile value is used", undefined, ["gw:small"]],
    ["session sets other options of the operation: the profile value is used", { catalogue: { operations: { select: { options: { max_picks: 2 } } } } }, ["gw:small"]],
  ])("%s", (_label, settings, expected) => {
    expect(modelsOf(settings as OperationsSettings | undefined)).toEqual(expected);
  });

  test("with no entry nothing changes", () => {
    expect(operationsWithModelDefaults(undefined, {})).toBeUndefined();
    expect(operationSettings(operationsWithModelDefaults(undefined, undefined), ID).executors.map((e) => e.model)).toEqual(["inherit"]);
  });
});
