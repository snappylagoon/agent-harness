import { describe, expect, test } from "bun:test";

import { SERVER, cli } from "./Support";
import { session } from "./rows/Row";

const SCRIPT = {
  "sessions.list": { items: [session], nextCursor: null },
  "sessions.get": { session, head: null, turnCount: 0 },
  "sessions.delete": { deleted: true, forksDetached: 0 },
};

describe("path aliases", () => {
  test.each([
    [["sessions", "list"], "sessions.list"],
    [["sessions", "get", "ses_1"], "sessions.get"],
    [["sessions", "delete", "ses_1", "--yes"], "sessions.delete"],
    [["sessions", "show", "ses_1"], "sessions.get"],
  ] as const)("%j calls %s", async (argv, method) => {
    const { code, fake } = await cli([...argv, ...SERVER], { script: SCRIPT });
    expect(code).toBe(0);
    expect(fake.calls.map((c) => c.method)).toContain(method);
  });

  test("a word that is a real command stays (sessions operations list)", async () => {
    const { code, out } = await cli(["sessions", "operations", "list", "--help"]);
    expect(code).toBe(0);
    expect(out).toContain("agha sessions operations list");
  });
});
