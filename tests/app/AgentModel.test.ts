import { describe, expect, test } from "bun:test";

import { DEFAULT_AGENT_MODEL, resolveAgentModel } from "@agent-harness/app/native/AgentModel";

describe("the host's default agent model of the desktop app", () => {
  test.each([
    ["nothing set: DeepSeek direct", null, undefined, "deepseek:deepseek-flash"],
    ["empty values are not a model", "", "  ", DEFAULT_AGENT_MODEL],
    ["the build's VITE_AGENT_MODEL", null, "bedrock-eu:a", "bedrock-eu:a"],
    ["the launcher's model (the live e2e run) wins over the build's", "bedrock-eu:b", "bedrock-eu:a", "bedrock-eu:b"],
    ["the launcher's model wins over the shipped default", " bedrock-eu:b ", undefined, "bedrock-eu:b"],
  ])("%s", (_name, launcher, build, expected) => {
    expect(resolveAgentModel(launcher, build)).toBe(expected);
  });
});
