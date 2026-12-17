import { describe, expect, test } from "bun:test";
import { join } from "node:path";

import { devAwsEnv, devPortEnv, modelSource } from "@agent-harness/app-scripts/ModelSource";

const ROOT = join(import.meta.dir, "..", "..");
const PROFILE = join(ROOT, "config", "profiles", "pc-aws-sso");

describe("the model files of the managed desktop engine", () => {
  test.each([
    ["nothing chosen: the shipped file", {}, join(ROOT, "config", "model_providers.yaml")],
    ["a profile: its file", { AGENT_HARNESS_MODEL_PROFILE: "pc-aws-sso" }, join(PROFILE, "model_providers.yaml")],
    ["a path wins over the profile", { AGENT_HARNESS_MODEL_PROFILE: "pc-aws-sso", AGENT_HARNESS_MODEL_PROVIDERS: join(ROOT, "config", "model_labs.yaml") }, join(ROOT, "config", "model_labs.yaml")],
  ])("%s", (_label, env, expected) => {
    expect(modelSource(ROOT, "model_providers.yaml", env)).toBe(expected);
  });

  test.each([
    [{ AGENT_HARNESS_MODEL_PROFILE: "no-such-profile" }],
    [{ AGENT_HARNESS_MODEL_PROFILE: "../x" }],
    [{ AGENT_HARNESS_MODEL_LABS: join(ROOT, "missing.yaml") }],
  ])("refuses %j", (env) => {
    expect(() => modelSource(ROOT, "model_labs.yaml", env)).toThrow();
  });
});

describe("the dev AWS environment of the engine bundle step", () => {
  test.each([
    [{}, {}],
    [{ AGENT_HARNESS_DEV_AWS_PROFILE: "" }, {}],
    [{ AGENT_HARNESS_DEV_AWS_PROFILE: "apex-dev", USERPROFILE: "C:/home" }, { AGENT_HARNESS_DEV_AWS_PROFILE: "apex-dev", USERPROFILE: "C:/home" }],
  ])("%j gives %j", (env, expected) => {
    expect(devAwsEnv(env)).toEqual(expected);
  });
});

describe("the dev port of the engine bundle step", () => {
  test.each([
    [{}, {}],
    [{ AGENT_HARNESS_DEV_PORT: "" }, {}],
    [{ AGENT_HARNESS_DEV_PORT: "abc" }, {}],
    [{ AGENT_HARNESS_DEV_PORT: "70000" }, {}],
    [{ AGENT_HARNESS_DEV_PORT: "14250" }, { AGENT_HARNESS_DEV_PORT: "14250" }],
  ])("%j gives %j", (env, expected) => {
    expect(devPortEnv(env)).toEqual(expected);
  });
});
