import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { DEFAULT_AGENT_MODEL_ENV, OPERATION_MODELS_ENV, operationModelsEnv, defaultAgentModelEnv, devAwsEnv, devPortEnv, modelSource, profileDefaultModel } from "@agent-harness/app-scripts/ModelSource";

const ROOT = join(import.meta.dir, "..", "..");
const PROFILE = join(ROOT, "config", "profiles", "pc-aws-sso");

describe("the model files of the managed desktop engine", () => {
  test.each([
    ["nothing chosen: the shipped file", {}, join(ROOT, "config", "model_providers.yaml")],
    ["a profile: its file", { AGENT_HARNESS_MODEL_PROFILE: "pc-aws-sso" }, join(PROFILE, "model_providers.yaml")],
    ["os-llm-gateway profile: its file", { AGENT_HARNESS_MODEL_PROFILE: "os-llm-gateway" }, join(ROOT, "config", "profiles", "os-llm-gateway", "model_providers.yaml")],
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
    [{ AGENT_HARNESS_DEV_AWS_PROFILE: "root-dev", USERPROFILE: "C:/home" }, { AGENT_HARNESS_DEV_AWS_PROFILE: "root-dev", USERPROFILE: "C:/home" }],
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

describe("the per-profile default agent model", () => {
  test.each([
    ["no profile", {}, null],
    ["profile without profile.yaml", { AGENT_HARNESS_MODEL_PROFILE: "pc-aws-sso" }, null],
    ["os-llm-gateway profile", { AGENT_HARNESS_MODEL_PROFILE: "os-llm-gateway" }, "outsystems-gateway:Claude (Auto-Router)"],
    ["explicit file override disables profile default", { AGENT_HARNESS_MODEL_PROFILE: "os-llm-gateway", AGENT_HARNESS_MODEL_PROVIDERS: join(ROOT, "config", "model_providers.yaml") }, null],
  ])("%s -> %p", (_label, env, expected) => {
    expect(profileDefaultModel(ROOT, env)).toBe(expected);
    expect(defaultAgentModelEnv(ROOT, env)).toEqual(expected === null ? {} : { [DEFAULT_AGENT_MODEL_ENV]: expected });
  });

  test("rejects a default_model that is not an offering of the profile", () => {
    const fakeRoot = mkdtempSync(join(tmpdir(), "profile-default-"));
    try {
      const dir = join(fakeRoot, "config", "profiles", "bad-default");
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "model_labs.yaml"), "labs: []\n");
      writeFileSync(
        join(dir, "model_providers.yaml"),
        `providers:\n  - id: gw\n    protocol: anthropic_messages\n    connection: { base_url: "https://gw.test", auth: bearer }\n    credential_ref: "secret:gateway:outsystems"\n    models:\n      - { id: "real-model", context_length: 1000, max_completion_tokens: 100, overrides: { input: { modalities: [text] }, output: { modalities: [text] } } }\n`,
      );
      writeFileSync(join(dir, "profile.yaml"), 'default_model: "gw:nonexistent"\n');
      expect(() => profileDefaultModel(fakeRoot, { AGENT_HARNESS_MODEL_PROFILE: "bad-default" })).toThrow("is not an offering");
    } finally {
      rmSync(fakeRoot, { recursive: true, force: true });
    }
  });
});

describe("the per-profile operation_models", () => {
  const PROVIDERS = `providers:\n  - id: gw\n    protocol: anthropic_messages\n    connection: { base_url: "https://gw.test", auth: bearer }\n    credential_ref: "secret:gateway:outsystems"\n    models:\n      - { id: "real-model", context_length: 1000, max_completion_tokens: 100, overrides: { input: { modalities: [text] }, output: { modalities: [text] } } }\n`;
  const withProfile = (profileYaml: string | null): { root: string; env: Record<string, string> } => {
    const root = mkdtempSync(join(tmpdir(), "profile-opmodels-"));
    const dir = join(root, "config", "profiles", "p");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "model_labs.yaml"), "labs: []\n");
    writeFileSync(join(dir, "model_providers.yaml"), PROVIDERS);
    if (profileYaml !== null) writeFileSync(join(dir, "profile.yaml"), profileYaml);
    return { root, env: { AGENT_HARNESS_MODEL_PROFILE: "p" } };
  };
  const run = (profileYaml: string | null, check: (root: string, env: Record<string, string>) => void): void => {
    const { root, env } = withProfile(profileYaml);
    try {
      check(root, env);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  };

  test("an accepted key goes into the env as JSON", () => {
    run("operation_models:\n  catalogue.select: gw:real-model\n", (root, env) => {
      expect(JSON.parse(operationModelsEnv(root, env)[OPERATION_MODELS_ENV] ?? "")).toEqual({ "catalogue.select": "gw:real-model" });
    });
  });

  test("no key gives no env", () => {
    run("default_model: gw:real-model\n", (root, env) => expect(operationModelsEnv(root, env)).toEqual({}));
    run(null, (root, env) => expect(operationModelsEnv(root, env)).toEqual({}));
  });

  test.each([
    ["an address that is not an offering", "operation_models:\n  catalogue.select: gw:nonexistent\n", "operation_models['catalogue.select'] 'gw:nonexistent' is not an offering of profile 'p' (has: gw:real-model)"],
    ["an unknown operation id", "operation_models:\n  nope.nothing: gw:real-model\n", "unknown operation 'nope.nothing'"],
    ["a value that is not a map", "operation_models: gw:real-model\n", "operation_models must be a map"],
  ])("refuses %s", (_label, yaml, message) => {
    run(yaml, (root, env) => expect(() => operationModelsEnv(root, env)).toThrow(message));
  });
});
