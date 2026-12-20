import { expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { AgentAccess, DEFAULT_PROJECT_AGENT, parseAgentYaml } from "@agent-harness/core";

test("the only bundled agent boots with the Agha index and progressive tool access", () => {
  const folder = join(import.meta.dir, "../../config/agents");
  const file = `${DEFAULT_PROJECT_AGENT}.agent.yaml`;
  expect(readdirSync(folder).filter((name) => name.endsWith(".agent.yaml"))).toEqual([file]);
  const parsed = parseAgentYaml(readFileSync(join(folder, file), "utf8"));
  expect(parsed.ok ? parsed.definition : parsed.errors).toMatchObject({
    agent: DEFAULT_PROJECT_AGENT,
    bootstrap_skill: DEFAULT_PROJECT_AGENT,
    tools: { access: AgentAccess.Write },
  });
  if (!parsed.ok) throw new Error("Invalid bundled agent");
  expect(parsed.definition.delegates).toBeUndefined();
  expect(parsed.definition.tools?.enabled).toBeUndefined();
});
