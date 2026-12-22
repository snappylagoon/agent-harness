import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { modelSource, profilePluginsSource } from "@agent-harness/app-scripts/ModelSource";

let root = "";
const put = (rel: string, text = "x: 1\n"): void => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), text);
};
const env = (profile?: string): Record<string, string> => (profile === undefined ? {} : { AGENT_HARNESS_MODEL_PROFILE: profile });

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "profile-res-"));
  put("config/model_labs.yaml");
  put("config/profiles/both/model_labs.yaml");
  put("local/profiles/both/model_labs.yaml");
  put("config/profiles/shipped/model_labs.yaml");
  put("local/profiles/shipped-gap/model_labs.yaml");
  put("config/profiles/shipped-gap/model_labs.yaml");
  rmSync(join(root, "local/profiles/shipped-gap"), { recursive: true });
  put("local/profiles/bad/model_labs.yaml");
  put("local/profiles/bad/plugins.yaml", 'plugins:\n  - module: "@local/fixture/X"\n');
  put("local/profiles/good/plugins.yaml", 'plugins:\n  - module: "@local/good/X"\n  - module: "./Other"\n');
  put("local/profiles/good/modules/X.ts", "export {};\n");
  put("local/profiles/none/model_labs.yaml");
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("profile search order", () => {
  test.each([
    ["no profile: the shipped file", undefined, () => join(root, "config", "model_labs.yaml")],
    ["local and shipped exist: the local file", "both", () => join(root, "local", "profiles", "both", "model_labs.yaml")],
    ["only shipped exists: the shipped profile file", "shipped", () => join(root, "config", "profiles", "shipped", "model_labs.yaml")],
  ])("%s", (_label, profile, expected) => {
    expect(modelSource(root, "model_labs.yaml", env(profile))).toBe(expected());
  });

  test("neither exists: the file is reported missing", () => {
    expect(() => modelSource(root, "model_labs.yaml", env("nowhere"))).toThrow("model profile file not found");
  });

  test("a local module without its file is refused", () => {
    expect(() => profilePluginsSource(root, env("bad"))).toThrow("local module not found: X");
  });
});

describe("profile plugins file", () => {
  test("none without a plugins.yaml", () => {
    expect(profilePluginsSource(root, env("none"))).toBeNull();
  });

  test("none without a profile", () => {
    expect(profilePluginsSource(root, env())).toBeNull();
  });

  test("the path when the module file exists", () => {
    expect(profilePluginsSource(root, env("good"))).toBe(join(root, "local", "profiles", "good", "plugins.yaml"));
  });
});
