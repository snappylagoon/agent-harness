import { describe, expect, test } from "bun:test";

import { HOST_MODEL_ENV, hostModelEnv, liveModel, MODEL_ENV, modelChanges } from "./Steps";

describe("liveModel", () => {
  test.each([
    ["a provider:offering address", "bedrock-eu:eu.anthropic.claude-haiku-5-5", "bedrock-eu:eu.anthropic.claude-haiku-5-5"],
    ["not set", undefined, ""],
    ["not an address", "haiku", ""],
    ["the scripted model is never a live model", "fake:scripted", ""],
  ])("%s", (_name, value, expected) => {
    expect(liveModel({ [MODEL_ENV]: value })).toBe(expected);
  });
});

describe("hostModelEnv", () => {
  test("makes the live model the host default; nothing without one", () => {
    expect(hostModelEnv("bedrock-eu:a")).toEqual({ [HOST_MODEL_ENV]: "bedrock-eu:a" });
    expect(hostModelEnv("")).toEqual({});
  });
});

describe("modelChanges", () => {
  test("lists a model change between turns, not a reasoning change or a day gap", () => {
    const turns = [
      { separators: [{ kind: "settings_changed", model: { from: "bedrock-eu:a", to: "fake:scripted" } }] },
      { separators: [{ kind: "settings_changed", model: null }, { kind: "day_gap" }] },
      {},
    ];
    expect(modelChanges(turns)).toEqual(["bedrock-eu:a to fake:scripted"]);
  });
});
