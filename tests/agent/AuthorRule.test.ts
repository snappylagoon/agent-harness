import { expect, test } from "bun:test";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..", "..");
const RULE =
  "When a call to an API, tool or method you do not know fails twice, stop guessing: call the docs tool (ui_plugin_read op docs for UI plugins) or ask the parent. Never probe names.";

test.each([
  "config/agents/builder.agent.yaml",
  "config/skills/agha-ui-plugin/SKILL.md",
])("%s carries the author rule", async (file) => {
  const text = await Bun.file(join(ROOT, file)).text();
  expect(text).toContain(RULE);
});

// The orchestrator carries the same rule in its own shorter words.
test("config/agents/orchestrator.agent.yaml carries the author rule, shortened", async () => {
  const text = await Bun.file(join(ROOT, "config/agents/orchestrator.agent.yaml")).text();
  expect(text).toContain("After two unfamiliar API/tool/method failures, consult docs (ui_plugin_read op docs for plugins) or ask the parent; never guess names.");
});
