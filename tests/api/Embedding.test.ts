import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HARNESS_PREFIX } from "@agent-harness/protocol";

import { call, cleanup, startServer } from "./Support";
import type { Running } from "./Support";

let running: Running;
let base: string;
const route = `${HARNESS_PREFIX}/config/embedding`;

beforeAll(async () => {
  base = mkdtempSync(join(tmpdir(), "embedapi-"));
  running = await startServer({ pluginOverrides: join(base, "plugin-overrides.json") }, {}, { embedModel: "embed" });
});
afterAll(async () => {
  await cleanup();
  try {
    rmSync(base, { recursive: true, force: true });
  } catch {
    // a locked file on Windows is left to the OS
  }
});

describe("embedding.get and embedding.set over REST", () => {
  test("get answers the model, the dimensions and the change state in snake_case", async () => {
    const got = await call(running, "GET", route);
    expect(got.status).toBe(200);
    expect(got.json.data).toMatchObject({ model: "none", dimensions: null, chosen: false, max_dimensions: 2000, change: { state: "idle", reason: null }, progress: null });
  });

  test("set without confirm asks; with confirm it applies and get shows it", async () => {
    expect((await call(running, "PUT", route, { body: { model: "fake:embed" } })).json.data).toMatchObject({ status: "needs_confirm", embedding: { model: "none" } });
    const applied = await call(running, "PUT", route, { body: { model: "fake:embed", confirm: true } });
    expect(applied.json.data).toMatchObject({ status: "applied", embedding: { model: "fake:embed", dimensions: 1024, chosen: true, change: { state: "applied" } } });
    expect((await call(running, "GET", route)).json.data).toMatchObject({ model: "fake:embed", dimensions: 1024 });
  });

  test.each([
    ["an unknown address", { model: "fake:nope", confirm: true }, "unknown_embedding_model"],
    ["too many dimensions", { model: "fake:embed", dimensions: 4096, confirm: true }, "embedding_dimensions_too_large"],
  ])("%s is refused with its code", async (_name, body, code) => {
    const refused = await call(running, "PUT", route, { body });
    expect(refused.status).toBe(422);
    expect(refused.json.error.code).toBe(code);
  });

  test("a token without config:admin is refused", async () => {
    expect((await call(running, "GET", route, { token: "agha_reader_secret" })).status).toBe(403);
    expect((await call(running, "PUT", route, { token: "agha_reader_secret", body: { model: "none" } })).status).toBe(403);
  });
});
