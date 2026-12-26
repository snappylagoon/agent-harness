import { expect, test } from "bun:test";

import { SERVER, cli } from "./Support";

for (const name of ["subagents", "delegates"] as const) {
  test.each([
    { argv: ["ses_1"], params: { session_id: "ses_1" } },
    { argv: ["--project", "prj_1"], params: { project_id: "prj_1" } },
  ])(`sessions ${name} dispatches $argv`, async ({ argv, params }) => {
    const method = `sessions.${name}` as const;
    const result = await cli(["sessions", name, ...argv, ...SERVER], { script: { [method]: { items: [], nextCursor: null } } });
    expect(result.code).toBe(0);
    expect(result.fake.calls).toContainEqual({ method, params });
    expect(result.out).toContain(`no ${name}`);
  });

  test.each([{ argv: [] }, { argv: ["ses_1", "--project", "prj_1"] }])(`sessions ${name} rejects ambiguous scope $argv`, async ({ argv }) => {
    const result = await cli(["sessions", name, ...argv, ...SERVER]);
    expect(result.code).not.toBe(0);
    expect(result.fake.calls).toHaveLength(0);
    expect(result.err).toContain("give a session id or --project");
  });
}

test.each([
  { count: { subagentsCancelled: 2, delegatesCancelled: 2 } },
  { count: { delegatesCancelled: 2 } },
])("host drain displays the subagent count from current or legacy servers: $count", async ({ count }) => {
  const result = await cli(["host", "drain", ...SERVER], { script: { "host.drain": { turnsEnded: 0, turnsWaiting: 0, turnsCancelled: 0, ...count, jobsCancelled: 0, errors: [] } } });
  expect(result.code).toBe(0);
  expect(result.out).toMatch(/subagents cancelled:\s+2/);
});
