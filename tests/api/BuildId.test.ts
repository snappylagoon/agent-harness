import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { UNKNOWN_BUILD_ID, buildId, formatBuildId, gitBuildId, givenBuildId } from "@agent-harness/api";

import { call, cleanup, startServer } from "./Support";
import type { Running } from "./Support";

// The build id: one value for /healthz and meta.info, and how it is formed from git.

const SHA = "a3594218c0ffee0123456789abcdef0123456789";

describe("formatBuildId", () => {
  const table: readonly (readonly [label: string, sha: string | undefined, dirty: boolean, expected: string])[] = [
    ["clean tree", SHA, false, SHA],
    ["git output with a newline", `${SHA}\n`, false, SHA],
    ["uncommitted changes", SHA, true, `${SHA}-dirty`],
    ["no git", undefined, false, UNKNOWN_BUILD_ID],
    ["not a sha", "fatal: not a git repository", false, UNKNOWN_BUILD_ID],
  ];
  test.each(table)("%s", (_label, sha, dirty, expected) => {
    expect(formatBuildId(sha, dirty)).toBe(expected);
  });
});

describe("givenBuildId (--build-id of BuildSidecar: one id for the driver and the engine)", () => {
  test.each([[SHA], [`${SHA}-dirty`], [UNKNOWN_BUILD_ID]])("%s is taken as given", (value) => expect(givenBuildId(value)).toBe(value));
  test.each([["short sha", "a3594218"], ["upper case", SHA.toUpperCase()], ["empty", ""], ["a path", "../x"], ["a suffix", `${SHA}-wip`]])("%s is refused", (_label, value) => expect(() => givenBuildId(value)).toThrow("build_id_invalid"));
});

test("outside a git work tree the id is unknown, without throwing", () => {
  const dir = mkdtempSync(join(tmpdir(), "agh-buildid-"));
  try {
    expect(gitBuildId(dir)).toBe(UNKNOWN_BUILD_ID);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("the served build id", () => {
  let running: Running;
  beforeAll(async () => {
    running = await startServer({});
  });
  afterAll(cleanup);

  test("/healthz and meta.info carry the same non-empty build_id", async () => {
    const health = await call(running, "GET", "/healthz", { token: null });
    const info = await call(running, "GET", "/api/v1/harness/meta", {});
    const fromHealth = (health.json as { data: { build_id: string } }).data.build_id;
    const fromInfo = (info.json as { data: { build_id: string } }).data.build_id;
    expect(fromHealth).not.toBe("");
    expect(fromHealth).toBe(buildId());
    expect(fromInfo).toBe(fromHealth);
  });
});
