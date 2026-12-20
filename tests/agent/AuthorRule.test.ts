import { expect, test } from "bun:test";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..", "..");
const RULE =
  "When a call to an API, tool or method you do not know fails twice, stop guessing: call the docs tool (ui_plugin_read op docs for UI plugins) or ask the parent. Never probe names.";

test("the UI plugin skill carries the author rule", async () => {
  const text = await Bun.file(join(ROOT, "config/skills/agha-ui-plugin/SKILL.md")).text();
  expect(text).toContain(RULE);
});
