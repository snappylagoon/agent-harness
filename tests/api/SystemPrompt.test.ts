import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HARNESS_PREFIX } from "@agent-harness/protocol";

import { call, cleanup, startServer } from "./Support";
import type { Running } from "./Support";

let running: Running;
let base: string;
const route = `${HARNESS_PREFIX}/system_prompt`;

beforeAll(async () => {
  base = mkdtempSync(join(tmpdir(), "sysprompt-api-"));
  running = await startServer({ systemPrompt: { dir: join(base, "prompt") } });
});
afterAll(async () => {
  await cleanup();
  try {
    rmSync(base, { recursive: true, force: true });
  } catch {
    // a locked file on Windows is left to the OS
  }
});

describe("system_prompt.get, set and reset over REST", () => {
  test("get answers in snake_case with no files saved", async () => {
    const got = await call(running, "GET", route);
    expect(got.status).toBe(200);
    expect(got.json.data).toMatchObject({ replacement: null, addition: null, writable: true });
  });

  test("set saves the addition, get shows it, reset removes only the replacement", async () => {
    const saved = await call(running, "PUT", route, { body: { replacement: "Mine.", addition: "Be brief." } });
    expect(saved.status).toBe(200);
    expect(saved.json.data).toMatchObject({ replacement: "Mine.", addition: "Be brief.", effective: "Mine.\n\nBe brief." });
    const reset = await call(running, "DELETE", route);
    expect(reset.json.data).toMatchObject({ replacement: null, addition: "Be brief." });
    expect(existsSync(join(base, "prompt", "system_prompt.md"))).toBe(false);
  });

  test("each save that changes a text adds a version, and get lists them newest first", async () => {
    await call(running, "PUT", route, { body: { addition: "One." } });
    await call(running, "PUT", route, { body: { addition: "One." } });
    await call(running, "PUT", route, { body: { addition: "Two." } });
    const got = await call(running, "GET", route);
    const versions = got.json.data.versions as { version: number; source: string; addition: string }[];
    expect(versions.slice(0, 2).map((one) => [one.addition, one.source])).toEqual([["Two.", "app"], ["One.", "app"]]);
    expect(versions[0]!.version).toBe(versions[1]!.version + 1);
  });

  test("a stale expected_revision is 409 and a text above 64 KiB is 422", async () => {
    const stale = await call(running, "PUT", route, { body: { addition: "x", expected_revision: "old" } });
    expect(stale.status).toBe(409);
    const large = await call(running, "PUT", route, { body: { addition: "x".repeat(64 * 1024 + 1) } });
    expect(large.status).toBe(422);
    expect(large.json.error.code).toBe("system_prompt_too_large");
  });

  test("a token without config:admin is refused", async () => {
    expect((await call(running, "GET", route, { token: "agha_reader_secret" })).status).toBe(403);
    expect((await call(running, "PUT", route, { token: "agha_reader_secret", body: { addition: "x" } })).status).toBe(403);
    expect((await call(running, "DELETE", route, { token: "agha_reader_secret" })).status).toBe(403);
  });
});
